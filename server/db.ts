import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient, ObjectId, type Db, type Collection } from 'mongodb';
import type {
  AvailabilityStatus,
  BookingRecord,
  CarRecord,
  CarType,
  FleetStats,
  UserRecord,
} from './types.ts';
import { escapeRegex, isValidObjectId } from './security.ts';

function generateObjectIdHex(): string {
  const ts = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0');
  const rand = crypto.randomBytes(8).toString('hex');
  return `${ts}${rand}`;
}

interface LocalStoreSchema {
  users: UserRecord[];
  cars: CarRecord[];
  bookings: BookingRecord[];
}

export class DatabaseService {
  private mongoClient: MongoClient | null = null;
  private mongoDb: Db | null = null;
  private mongoConnectPromise: Promise<Db> | null = null;
  private readonly storePath: string;

  constructor(storePath?: string) {
    this.storePath = storePath || process.env['DRIVEFLEET_STORE_PATH'] || path.resolve('/tmp', 'drivefleet-data.json');
  }

  public isMongoConfigured(): boolean {
    return Boolean(process.env['MONGODB_URI']?.trim());
  }

  private async getMongoDb(): Promise<Db> {
    if (this.mongoDb) return this.mongoDb;
    if (this.mongoConnectPromise) return this.mongoConnectPromise;

    const uri = process.env['MONGODB_URI']?.trim();
    if (!uri) {
      throw new Error('MONGODB_URI is not configured');
    }

    this.mongoConnectPromise = (async () => {
      const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
      await client.connect();
      const dbName = process.env['MONGODB_DB_NAME']?.trim() || 'drivefleet';
      const db = client.db(dbName);

      // Ensure unique & query indexes
      await Promise.all([
        db.collection('users').createIndex({ email: 1 }, { unique: true }),
        db.collection('users').createIndex({ googleSub: 1 }, { unique: true, sparse: true }),
        db.collection('cars').createIndex({ ownerId: 1 }),
        db.collection('cars').createIndex({ type: 1, availability: 1 }),
        db.collection('bookings').createIndex({ userId: 1 }),
        db.collection('bookings').createIndex({ carId: 1, status: 1 }),
      ]);

      this.mongoClient = client;
      this.mongoDb = db;
      return db;
    })();

    try {
      return await this.mongoConnectPromise;
    } catch (err) {
      this.mongoConnectPromise = null;
      throw err;
    }
  }

  private readLocalStore(): LocalStoreSchema {
    try {
      if (!fs.existsSync(this.storePath)) {
        return { users: [], cars: [], bookings: [] };
      }
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LocalStoreSchema>;
      return {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        cars: Array.isArray(parsed.cars) ? parsed.cars : [],
        bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
      };
    } catch {
      return { users: [], cars: [], bookings: [] };
    }
  }

  private writeLocalStore(data: LocalStoreSchema): void {
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.storePath, JSON.stringify(data, null, 2), 'utf8');
  }

  private mapMongoDoc<T extends { _id: string }>(doc: Record<string, unknown> | null): T | null {
    if (!doc) return null;
    const rawId = doc['_id'];
    const id = rawId instanceof ObjectId ? rawId.toHexString() : String(rawId);
    return { ...doc, _id: id } as unknown as T;
  }

  // ==================== USERS ====================

  public async findUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const doc = await db.collection('users').findOne({ email: normalized });
      return this.mapMongoDoc<UserRecord>(doc);
    }
    const store = this.readLocalStore();
    return store.users.find((u) => u.email.toLowerCase() === normalized) || null;
  }

  public async findUserByGoogleSub(googleSub: string): Promise<UserRecord | null> {
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const doc = await db.collection('users').findOne({ googleSub });
      return this.mapMongoDoc<UserRecord>(doc);
    }
    const store = this.readLocalStore();
    return store.users.find((u) => u.googleSub === googleSub) || null;
  }

  public async findUserById(id: string): Promise<UserRecord | null> {
    if (!isValidObjectId(id)) return null;
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const doc = await db.collection('users').findOne({ _id: new ObjectId(id) });
      return this.mapMongoDoc<UserRecord>(doc);
    }
    const store = this.readLocalStore();
    return store.users.find((u) => u._id === id) || null;
  }

  public async createUser(input: Omit<UserRecord, '_id' | 'createdAt'>): Promise<UserRecord> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const createdAt = new Date().toISOString();

    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const _id = new ObjectId();
      const doc = {
        _id,
        ...input,
        email: normalizedEmail,
        createdAt,
      };
      await db.collection('users').insertOne(doc);
      return { ...input, _id: _id.toHexString(), email: normalizedEmail, createdAt };
    }

    const store = this.readLocalStore();
    if (store.users.some((u) => u.email.toLowerCase() === normalizedEmail)) {
      throw new Error('DUPLICATE_EMAIL');
    }
    const newUser: UserRecord = {
      ...input,
      _id: generateObjectIdHex(),
      email: normalizedEmail,
      createdAt,
    };
    store.users.push(newUser);
    this.writeLocalStore(store);
    return newUser;
  }

  public async linkGoogleAccount(
    userId: string,
    googleSub: string,
    photoURL?: string
  ): Promise<UserRecord | null> {
    if (!isValidObjectId(userId)) return null;

    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const updates: Record<string, unknown> = {
        googleSub,
        authProvider: 'linked',
        emailVerified: true,
      };
      if (photoURL) updates['photoURL'] = photoURL;
      const result = await db
        .collection('users')
        .findOneAndUpdate(
          { _id: new ObjectId(userId) },
          { $set: updates },
          { returnDocument: 'after' }
        );
      return this.mapMongoDoc<UserRecord>(result);
    }

    const store = this.readLocalStore();
    const idx = store.users.findIndex((u) => u._id === userId);
    if (idx === -1) return null;
    store.users[idx] = {
      ...store.users[idx],
      googleSub,
      authProvider: 'linked',
      emailVerified: true,
      photoURL: photoURL || store.users[idx].photoURL,
    };
    this.writeLocalStore(store);
    return store.users[idx];
  }

  // ==================== CARS ====================

  public async findCars(filters?: {
    search?: string;
    types?: CarType[];
    availability?: AvailabilityStatus;
    ownerId?: string;
  }): Promise<CarRecord[]> {
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const query: Record<string, unknown> = {};

      if (filters?.search?.trim()) {
        const safeRegex = escapeRegex(filters.search.trim());
        query['$or'] = [
          { name: { $regex: safeRegex, $options: 'i' } },
          { brand: { $regex: safeRegex, $options: 'i' } },
          { pickupLocation: { $regex: safeRegex, $options: 'i' } },
        ];
      }

      if (filters?.types && filters.types.length > 0) {
        query['type'] = { $in: filters.types };
      }

      if (filters?.availability) {
        query['availability'] = filters.availability;
      }

      if (filters?.ownerId) {
        query['ownerId'] = filters.ownerId;
      }

      const docs = await db.collection('cars').find(query).sort({ createdAt: -1 }).toArray();
      return docs.map((d) => this.mapMongoDoc<CarRecord>(d)!);
    }

    const store = this.readLocalStore();
    let cars = [...store.cars].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    if (filters?.search?.trim()) {
      const regex = new RegExp(escapeRegex(filters.search.trim()), 'i');
      cars = cars.filter(
        (c) => regex.test(c.name) || regex.test(c.brand) || regex.test(c.pickupLocation)
      );
    }

    if (filters?.types && filters.types.length > 0) {
      cars = cars.filter((c) => filters.types!.includes(c.type));
    }

    if (filters?.availability) {
      cars = cars.filter((c) => c.availability === filters.availability);
    }

    if (filters?.ownerId) {
      cars = cars.filter((c) => c.ownerId === filters.ownerId);
    }

    return cars;
  }

  public async getFleetStats(): Promise<FleetStats> {
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const [totalVehicles, availableVehicles, totalBookings] = await Promise.all([
        db.collection('cars').countDocuments(),
        db.collection('cars').countDocuments({ availability: 'Available' }),
        db.collection('bookings').countDocuments({ status: { $ne: 'Cancelled' } }),
      ]);
      return { totalVehicles, availableVehicles, totalBookings };
    }

    const store = this.readLocalStore();
    return {
      totalVehicles: store.cars.length,
      availableVehicles: store.cars.filter((c) => c.availability === 'Available').length,
      totalBookings: store.bookings.filter((b) => b.status !== 'Cancelled').length,
    };
  }

  public async getCarById(id: string): Promise<CarRecord | null> {
    if (!isValidObjectId(id)) return null;
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const doc = await db.collection('cars').findOne({ _id: new ObjectId(id) });
      return this.mapMongoDoc<CarRecord>(doc);
    }
    const store = this.readLocalStore();
    return store.cars.find((c) => c._id === id) || null;
  }

  public async createCar(
    input: Omit<CarRecord, '_id' | 'createdAt' | 'booking_count'>
  ): Promise<CarRecord> {
    const createdAt = new Date().toISOString();
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const _id = new ObjectId();
      const doc = { ...input, _id, booking_count: 0, createdAt };
      await db.collection('cars').insertOne(doc);
      return { ...input, _id: _id.toHexString(), booking_count: 0, createdAt };
    }

    const store = this.readLocalStore();
    const newCar: CarRecord = {
      ...input,
      _id: generateObjectIdHex(),
      booking_count: 0,
      createdAt,
    };
    store.cars.unshift(newCar);
    this.writeLocalStore(store);
    return newCar;
  }

  public async updateCar(
    id: string,
    ownerId: string,
    updates: Partial<
      Pick<CarRecord, 'dailyPrice' | 'description' | 'availability' | 'image' | 'type' | 'pickupLocation'>
    >
  ): Promise<{ car?: CarRecord; status: 'ok' | 'not_found' | 'forbidden' }> {
    if (!isValidObjectId(id)) return { status: 'not_found' };

    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const existing = await db.collection('cars').findOne({ _id: new ObjectId(id) });
      if (!existing) return { status: 'not_found' };
      if (existing['ownerId'] !== ownerId) return { status: 'forbidden' };

      const updated = await db
        .collection('cars')
        .findOneAndUpdate(
          { _id: new ObjectId(id), ownerId },
          { $set: updates },
          { returnDocument: 'after' }
        );
      return { status: 'ok', car: this.mapMongoDoc<CarRecord>(updated) || undefined };
    }

    const store = this.readLocalStore();
    const idx = store.cars.findIndex((c) => c._id === id);
    if (idx === -1) return { status: 'not_found' };
    if (store.cars[idx].ownerId !== ownerId) return { status: 'forbidden' };

    store.cars[idx] = { ...store.cars[idx], ...updates };
    this.writeLocalStore(store);
    return { status: 'ok', car: store.cars[idx] };
  }

  public async deleteCar(
    id: string,
    ownerId: string
  ): Promise<'ok' | 'not_found' | 'forbidden'> {
    if (!isValidObjectId(id)) return 'not_found';

    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const existing = await db.collection('cars').findOne({ _id: new ObjectId(id) });
      if (!existing) return 'not_found';
      if (existing['ownerId'] !== ownerId) return 'forbidden';

      await db.collection('cars').deleteOne({ _id: new ObjectId(id), ownerId });
      return 'ok';
    }

    const store = this.readLocalStore();
    const existing = store.cars.find((c) => c._id === id);
    if (!existing) return 'not_found';
    if (existing.ownerId !== ownerId) return 'forbidden';

    store.cars = store.cars.filter((c) => c._id !== id);
    this.writeLocalStore(store);
    return 'ok';
  }

  // ==================== BOOKINGS ====================

  public async hasOverlappingBooking(
    carId: string,
    startDate: string,
    endDate: string
  ): Promise<boolean> {
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const conflict = await db.collection('bookings').findOne({
        carId,
        status: 'Confirmed',
        startDate: { $lte: endDate },
        endDate: { $gte: startDate },
      });
      return Boolean(conflict);
    }

    const store = this.readLocalStore();
    return store.bookings.some(
      (b) =>
        b.carId === carId &&
        b.status === 'Confirmed' &&
        b.startDate <= endDate &&
        b.endDate >= startDate
    );
  }

  public async createBooking(
    input: Omit<BookingRecord, '_id' | 'bookingDate' | 'status'>
  ): Promise<BookingRecord> {
    const bookingDate = new Date().toISOString();
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const _id = new ObjectId();
      const doc = { ...input, _id, bookingDate, status: 'Confirmed' as const };
      await db.collection('bookings').insertOne(doc);
      // Atomic $inc on booking_count
      await db
        .collection('cars')
        .updateOne({ _id: new ObjectId(input.carId) }, { $inc: { booking_count: 1 } });
      return { ...input, _id: _id.toHexString(), bookingDate, status: 'Confirmed' };
    }

    const store = this.readLocalStore();
    const carIdx = store.cars.findIndex((c) => c._id === input.carId);
    if (carIdx === -1) throw new Error('CAR_NOT_FOUND');

    store.cars[carIdx].booking_count = (store.cars[carIdx].booking_count || 0) + 1;
    const newBooking: BookingRecord = {
      ...input,
      _id: generateObjectIdHex(),
      bookingDate,
      status: 'Confirmed',
    };
    store.bookings.unshift(newBooking);
    this.writeLocalStore(store);
    return newBooking;
  }

  public async getUserBookings(userId: string): Promise<BookingRecord[]> {
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const docs = await db
        .collection('bookings')
        .find({ userId })
        .sort({ bookingDate: -1 })
        .toArray();
      return docs.map((d) => this.mapMongoDoc<BookingRecord>(d)!);
    }

    const store = this.readLocalStore();
    return store.bookings
      .filter((b) => b.userId === userId)
      .sort((a, b) => new Date(b.bookingDate).getTime() - new Date(a.bookingDate).getTime());
  }

  public async cancelBooking(
    bookingId: string,
    userId: string
  ): Promise<{ status: 'ok' | 'not_found' | 'forbidden' | 'already_cancelled'; booking?: BookingRecord }> {
    if (!isValidObjectId(bookingId)) return { status: 'not_found' };

    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      const existing = await db.collection('bookings').findOne({ _id: new ObjectId(bookingId) });
      if (!existing) return { status: 'not_found' };
      if (existing['userId'] !== userId) return { status: 'forbidden' };
      if (existing['status'] === 'Cancelled') return { status: 'already_cancelled' };

      const updated = await db
        .collection('bookings')
        .findOneAndUpdate(
          { _id: new ObjectId(bookingId), userId },
          { $set: { status: 'Cancelled' } },
          { returnDocument: 'after' }
        );
      return { status: 'ok', booking: this.mapMongoDoc<BookingRecord>(updated) || undefined };
    }

    const store = this.readLocalStore();
    const idx = store.bookings.findIndex((b) => b._id === bookingId);
    if (idx === -1) return { status: 'not_found' };
    if (store.bookings[idx].userId !== userId) return { status: 'forbidden' };
    if (store.bookings[idx].status === 'Cancelled') return { status: 'already_cancelled' };

    store.bookings[idx] = { ...store.bookings[idx], status: 'Cancelled' };
    this.writeLocalStore(store);
    return { status: 'ok', booking: store.bookings[idx] };
  }

  public async close(): Promise<void> {
    if (this.mongoClient) {
      await this.mongoClient.close();
      this.mongoClient = null;
      this.mongoDb = null;
      this.mongoConnectPromise = null;
    }
  }

  // Expose helper for verifying collection availability
  public async ping(): Promise<{ ok: boolean; mode: 'mongodb' | 'local-store' }> {
    if (this.isMongoConfigured()) {
      const db = await this.getMongoDb();
      await db.command({ ping: 1 });
      return { ok: true, mode: 'mongodb' };
    }
    return { ok: true, mode: 'local-store' };
  }
}

export const db = new DatabaseService();
export type { Collection };

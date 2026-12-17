import { Router } from 'express';
import { db } from '../db.ts';
import { requireAuth, requireCsrfProtection, type AuthenticatedRequest } from '../middleware.ts';
import { isSafeImageUrl, isValidObjectId } from '../security.ts';
import type { AvailabilityStatus, CarType, FuelType, TransmissionType } from '../types.ts';

const VALID_CAR_TYPES = new Set<CarType>(['Sedan', 'SUV', 'Luxury', 'Sports', 'Electric', 'Hatchback']);
const VALID_AVAILABILITY = new Set<AvailabilityStatus>(['Available', 'Rented', 'Maintenance']);
const VALID_FUELS = new Set<FuelType>(['Electric', 'Hybrid', 'Petrol', 'Diesel']);
const VALID_TRANSMISSIONS = new Set<TransmissionType>(['Automatic', 'Manual']);

export function createCarsRouter(): Router {
  const router = Router();

  // GET /api/cars/stats
  router.get('/api/cars/stats', async (_req, res) => {
    try {
      const stats = await db.getFleetStats();
      res.json(stats);
    } catch (err) {
      console.error('Stats fetch error:', err);
      res.status(500).json({ error: 'Failed to fetch fleet statistics.' });
    }
  });

  // GET /api/cars/mine (Protected: host's own listings)
  router.get('/api/cars/mine', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const cars = await db.findCars({ ownerId: req.authUser!._id });
      res.json({ cars });
    } catch (err) {
      console.error('Host cars fetch error:', err);
      res.status(500).json({ error: 'Failed to retrieve your vehicle listings.' });
    }
  });

  // GET /api/cars (Public: search by name/brand/location and filter by car type/availability)
  router.get('/api/cars', async (req, res) => {
    try {
      const search = typeof req.query['search'] === 'string' ? req.query['search'].slice(0, 100) : '';
      const rawType = typeof req.query['type'] === 'string' ? req.query['type'] : '';
      const rawAvailability = typeof req.query['availability'] === 'string' ? req.query['availability'] : '';

      const types: CarType[] = [];
      if (rawType && rawType !== 'ALL') {
        for (const item of rawType.split(',')) {
          const trimmed = item.trim() as CarType;
          if (!VALID_CAR_TYPES.has(trimmed)) {
            res.status(400).json({ error: 'Invalid car type filter.' });
            return;
          }
          types.push(trimmed);
        }
      }

      let availability: AvailabilityStatus | undefined;
      if (rawAvailability) {
        if (!VALID_AVAILABILITY.has(rawAvailability as AvailabilityStatus)) {
          res.status(400).json({ error: 'Invalid availability filter.' });
          return;
        }
        availability = rawAvailability as AvailabilityStatus;
      }

      const [cars, stats] = await Promise.all([
        db.findCars({
          search: search || undefined,
          types: types.length > 0 ? types : undefined,
          availability,
        }),
        db.getFleetStats(),
      ]);

      res.json({ cars, stats });
    } catch (err) {
      console.error('List cars error:', err);
      res.status(500).json({ error: 'Failed to fetch vehicles.' });
    }
  });

  // GET /api/cars/:id
  router.get('/api/cars/:id', async (req, res) => {
    try {
      const id = String(req.params['id'] || '');
      if (!isValidObjectId(id)) {
        res.status(404).json({ error: 'Vehicle not found.' });
        return;
      }
      const car = await db.getCarById(id);
      if (!car) {
        res.status(404).json({ error: 'Vehicle not found.' });
        return;
      }
      res.json({ car });
    } catch (err) {
      console.error('Get car details error:', err);
      res.status(500).json({ error: 'Failed to load vehicle details.' });
    }
  });

  // POST /api/cars (Protected: create car listing)
  router.post('/api/cars', requireAuth, requireCsrfProtection, async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
      const brandInput = typeof body['brand'] === 'string' ? body['brand'].trim() : '';
      const type = body['type'] as CarType;
      const dailyPrice = Number(body['dailyPrice']);
      const image = typeof body['image'] === 'string' ? body['image'].trim() : '';
      const seatCapacity = Number(body['seatCapacity']);
      const fuelType = (body['fuelType'] as FuelType) || 'Petrol';
      const transmission = (body['transmission'] as TransmissionType) || 'Automatic';
      const pickupLocation = typeof body['pickupLocation'] === 'string' ? body['pickupLocation'].trim() : '';
      const description = typeof body['description'] === 'string' ? body['description'].trim() : '';
      const availability = (body['availability'] as AvailabilityStatus) || 'Available';

      if (!name || name.length < 2 || name.length > 120) {
        res.status(400).json({ error: 'Car name must be between 2 and 120 characters.' });
        return;
      }
      if (!VALID_CAR_TYPES.has(type)) {
        res.status(400).json({ error: 'Invalid car type selected.' });
        return;
      }
      if (!Number.isFinite(dailyPrice) || dailyPrice <= 0 || dailyPrice > 100000) {
        res.status(400).json({ error: 'Daily rent price must be a valid positive number.' });
        return;
      }
      if (!isSafeImageUrl(image)) {
        res.status(400).json({ error: 'Please provide a valid http:// or https:// image URL.' });
        return;
      }
      if (!Number.isInteger(seatCapacity) || seatCapacity < 1 || seatCapacity > 15) {
        res.status(400).json({ error: 'Seat capacity must be between 1 and 15.' });
        return;
      }
      if (!VALID_FUELS.has(fuelType)) {
        res.status(400).json({ error: 'Invalid fuel type selected.' });
        return;
      }
      if (!VALID_TRANSMISSIONS.has(transmission)) {
        res.status(400).json({ error: 'Invalid transmission selected.' });
        return;
      }
      if (!pickupLocation || pickupLocation.length < 3 || pickupLocation.length > 200) {
        res.status(400).json({ error: 'Pickup location must be between 3 and 200 characters.' });
        return;
      }
      if (!description || description.length < 10 || description.length > 2000) {
        res.status(400).json({ error: 'Description must be between 10 and 2000 characters.' });
        return;
      }
      if (!VALID_AVAILABILITY.has(availability)) {
        res.status(400).json({ error: 'Invalid availability status.' });
        return;
      }

      const rawFeatures = Array.isArray(body['features']) ? body['features'] : [];
      const features = rawFeatures
        .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        .map((f) => f.trim().slice(0, 60))
        .slice(0, 12);

      const user = req.authUser!;
      const brand = brandInput || name.split(/\s+/)[0] || 'Vehicle';

      const car = await db.createCar({
        name,
        brand: brand.slice(0, 60),
        type,
        dailyPrice: Math.round(dailyPrice * 100) / 100,
        image,
        seatCapacity,
        fuelType,
        transmission,
        pickupLocation,
        description,
        availability,
        features,
        ownerId: user._id,
        ownerName: user.name,
        ownerEmail: user.email,
      });

      res.status(201).json({ car });
    } catch (err) {
      console.error('Create car error:', err);
      res.status(500).json({ error: 'Failed to create vehicle listing.' });
    }
  });

  // PATCH /api/cars/:id (Protected: owner-only update)
  router.patch('/api/cars/:id', requireAuth, requireCsrfProtection, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params['id'] || '');
      if (!isValidObjectId(id)) {
        res.status(404).json({ error: 'Vehicle listing not found.' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const updates: {
        dailyPrice?: number;
        description?: string;
        availability?: AvailabilityStatus;
        image?: string;
        type?: CarType;
        pickupLocation?: string;
      } = {};

      if (body['dailyPrice'] !== undefined) {
        const price = Number(body['dailyPrice']);
        if (!Number.isFinite(price) || price <= 0 || price > 100000) {
          res.status(400).json({ error: 'Daily rent price must be greater than $0.' });
          return;
        }
        updates.dailyPrice = Math.round(price * 100) / 100;
      }

      if (body['description'] !== undefined) {
        const desc = typeof body['description'] === 'string' ? body['description'].trim() : '';
        if (desc.length < 10 || desc.length > 2000) {
          res.status(400).json({ error: 'Description must be between 10 and 2000 characters.' });
          return;
        }
        updates.description = desc;
      }

      if (body['availability'] !== undefined) {
        const status = body['availability'] as AvailabilityStatus;
        if (!VALID_AVAILABILITY.has(status)) {
          res.status(400).json({ error: 'Invalid availability status.' });
          return;
        }
        updates.availability = status;
      }

      if (body['image'] !== undefined) {
        const img = typeof body['image'] === 'string' ? body['image'].trim() : '';
        if (!isSafeImageUrl(img)) {
          res.status(400).json({ error: 'Please provide a valid http:// or https:// image URL.' });
          return;
        }
        updates.image = img;
      }

      if (body['type'] !== undefined) {
        const type = body['type'] as CarType;
        if (!VALID_CAR_TYPES.has(type)) {
          res.status(400).json({ error: 'Invalid vehicle category.' });
          return;
        }
        updates.type = type;
      }

      if (body['pickupLocation'] !== undefined) {
        const loc = typeof body['pickupLocation'] === 'string' ? body['pickupLocation'].trim() : '';
        if (loc.length < 3 || loc.length > 200) {
          res.status(400).json({ error: 'Pickup location must be between 3 and 200 characters.' });
          return;
        }
        updates.pickupLocation = loc;
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: 'No valid update fields provided.' });
        return;
      }

      const result = await db.updateCar(id, req.authUser!._id, updates);
      if (result.status === 'not_found') {
        res.status(404).json({ error: 'Vehicle listing not found.' });
        return;
      }
      if (result.status === 'forbidden') {
        res.status(403).json({ error: 'Forbidden: You can only update your own vehicle listings.' });
        return;
      }

      res.json({ car: result.car });
    } catch (err) {
      console.error('Update car error:', err);
      res.status(500).json({ error: 'Failed to update vehicle listing.' });
    }
  });

  // DELETE /api/cars/:id (Protected: owner-only delete)
  router.delete('/api/cars/:id', requireAuth, requireCsrfProtection, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params['id'] || '');
      if (!isValidObjectId(id)) {
        res.status(404).json({ error: 'Vehicle listing not found.' });
        return;
      }

      const status = await db.deleteCar(id, req.authUser!._id);
      if (status === 'not_found') {
        res.status(404).json({ error: 'Vehicle listing not found.' });
        return;
      }
      if (status === 'forbidden') {
        res.status(403).json({ error: 'Forbidden: You can only delete your own vehicle listings.' });
        return;
      }

      res.json({ ok: true });
    } catch (err) {
      console.error('Delete car error:', err);
      res.status(500).json({ error: 'Failed to delete vehicle listing.' });
    }
  });

  return router;
}

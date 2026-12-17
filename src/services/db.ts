import { AvailabilityStatus, Booking, Car, CarType, FleetStats, User } from '../types';

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...options,
    credentials: 'include',
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      `Request failed with status ${response.status}`;
    throw new Error(message);
  }

  return data as T;
}

class DriveFleetApiClient {
  // ==================== AUTH ====================

  public async getCurrentUser(): Promise<User | null> {
    try {
      const data = await apiRequest<{ user: User }>('/api/auth/me', { method: 'GET' });
      return data.user;
    } catch {
      return null;
    }
  }

  public async registerUser(payload: {
    name: string;
    email: string;
    password: string;
    photoURL?: string;
  }): Promise<User> {
    const data = await apiRequest<{ user: User }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.user;
  }

  public async loginUser(email: string, password: string): Promise<User> {
    const data = await apiRequest<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    return data.user;
  }

  public async logoutUser(): Promise<void> {
    await apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  }

  public async getGoogleOAuthStatus(): Promise<{ configured: boolean; redirectUri: string }> {
    return apiRequest<{ configured: boolean; redirectUri: string }>('/api/auth/google/status', {
      method: 'GET',
    });
  }

  public async getGoogleOAuthUrl(): Promise<string> {
    const data = await apiRequest<{ url: string }>('/api/auth/google/url', { method: 'GET' });
    return data.url;
  }

  public async linkGoogleAccount(password: string): Promise<User> {
    const data = await apiRequest<{ user: User }>('/api/auth/google/link', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    return data.user;
  }

  // ==================== CARS ====================

  public async findCars(query?: {
    search?: string;
    type?: CarType | 'ALL';
    availability?: AvailabilityStatus;
  }): Promise<Car[]> {
    const params = new URLSearchParams();
    if (query?.search?.trim()) params.set('search', query.search.trim());
    if (query?.type && query.type !== 'ALL') params.set('type', query.type);
    if (query?.availability) params.set('availability', query.availability);

    const qs = params.toString();
    const data = await apiRequest<{ cars: Car[] }>(`/api/cars${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
    return data.cars;
  }

  public async getFleetStats(): Promise<FleetStats> {
    return apiRequest<FleetStats>('/api/cars/stats', { method: 'GET' });
  }

  public async getMyAddedCars(): Promise<Car[]> {
    const data = await apiRequest<{ cars: Car[] }>('/api/cars/mine', { method: 'GET' });
    return data.cars;
  }

  public async getCarById(id: string): Promise<Car | null> {
    try {
      const data = await apiRequest<{ car: Car }>(`/api/cars/${encodeURIComponent(id)}`, {
        method: 'GET',
      });
      return data.car;
    } catch {
      return null;
    }
  }

  public async insertCar(carData: {
    name: string;
    brand?: string;
    type: CarType;
    dailyPrice: number;
    image: string;
    seatCapacity: number;
    fuelType: 'Electric' | 'Hybrid' | 'Petrol' | 'Diesel';
    transmission: 'Automatic' | 'Manual';
    pickupLocation: string;
    description: string;
    availability: AvailabilityStatus;
    features?: string[];
  }): Promise<Car> {
    const data = await apiRequest<{ car: Car }>('/api/cars', {
      method: 'POST',
      body: JSON.stringify(carData),
    });
    return data.car;
  }

  public async updateCar(
    id: string,
    updateFields: Partial<{
      dailyPrice: number;
      description: string;
      availability: AvailabilityStatus;
      image: string;
      type: CarType;
      pickupLocation: string;
    }>
  ): Promise<Car> {
    const data = await apiRequest<{ car: Car }>(`/api/cars/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(updateFields),
    });
    return data.car;
  }

  public async deleteCar(id: string): Promise<boolean> {
    await apiRequest<{ ok: boolean }>(`/api/cars/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return true;
  }

  // ==================== BOOKINGS ====================

  public async createBooking(bookingData: {
    carId: string;
    startDate: string;
    endDate: string;
    driverNeeded: boolean;
    specialNote?: string;
  }): Promise<Booking> {
    const data = await apiRequest<{ booking: Booking }>('/api/bookings', {
      method: 'POST',
      body: JSON.stringify(bookingData),
    });
    return data.booking;
  }

  public async getUserBookings(): Promise<Booking[]> {
    const data = await apiRequest<{ bookings: Booking[] }>('/api/bookings/mine', {
      method: 'GET',
    });
    return data.bookings;
  }

  public async cancelBooking(bookingId: string): Promise<Booking> {
    const data = await apiRequest<{ booking: Booking }>(
      `/api/bookings/${encodeURIComponent(bookingId)}/cancel`,
      { method: 'PATCH' }
    );
    return data.booking;
  }
}

export const db = new DriveFleetApiClient();

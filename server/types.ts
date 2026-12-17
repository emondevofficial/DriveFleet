export type CarType = 'Sedan' | 'SUV' | 'Luxury' | 'Sports' | 'Electric' | 'Hatchback';
export type AvailabilityStatus = 'Available' | 'Rented' | 'Maintenance';
export type FuelType = 'Electric' | 'Hybrid' | 'Petrol' | 'Diesel';
export type TransmissionType = 'Automatic' | 'Manual';
export type AuthProvider = 'local' | 'google' | 'linked';

export interface UserRecord {
  _id: string;
  name: string;
  email: string;
  photoURL?: string;
  role: 'user' | 'admin';
  authProvider: AuthProvider;
  googleSub?: string;
  emailVerified: boolean;
  passwordHash?: string;
  createdAt: string;
}

export interface SafeUser {
  _id: string;
  name: string;
  email: string;
  photoURL?: string;
  role: 'user' | 'admin';
  authProvider: AuthProvider;
  createdAt: string;
}

export interface CarRecord {
  _id: string;
  name: string;
  brand: string;
  type: CarType;
  dailyPrice: number;
  image: string;
  seatCapacity: number;
  fuelType: FuelType;
  transmission: TransmissionType;
  pickupLocation: string;
  description: string;
  availability: AvailabilityStatus;
  booking_count: number;
  features: string[];
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  createdAt: string;
}

export interface BookingRecord {
  _id: string;
  carId: string;
  carName: string;
  carImage: string;
  carType: CarType;
  pickupLocation: string;
  userId: string;
  userName: string;
  userEmail: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  dailyPrice: number;
  driverNeeded: boolean;
  driverFee: number;
  totalPrice: number;
  specialNote?: string;
  bookingDate: string;
  status: 'Confirmed' | 'Completed' | 'Cancelled';
}

export interface FleetStats {
  totalVehicles: number;
  availableVehicles: number;
  totalBookings: number;
}

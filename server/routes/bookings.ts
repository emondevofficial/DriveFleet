import { Router } from 'express';
import { db } from '../db.ts';
import { requireAuth, requireCsrfProtection, type AuthenticatedRequest } from '../middleware.ts';
import { isValidObjectId } from '../security.ts';

const DRIVER_FEE_PER_DAY = 45;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function createBookingsRouter(): Router {
  const router = Router();

  // GET /api/bookings/mine (Protected: current user's bookings only)
  router.get('/api/bookings/mine', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const bookings = await db.getUserBookings(req.authUser!._id);
      res.json({ bookings });
    } catch (err) {
      console.error('Fetch bookings error:', err);
      res.status(500).json({ error: 'Failed to load your bookings.' });
    }
  });

  // POST /api/bookings (Protected: server-side total calculation + atomic $inc booking_count)
  router.post('/api/bookings', requireAuth, requireCsrfProtection, async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const carId = typeof body['carId'] === 'string' ? body['carId'].trim() : '';
      const startDate = typeof body['startDate'] === 'string' ? body['startDate'].trim() : '';
      const endDate = typeof body['endDate'] === 'string' ? body['endDate'].trim() : '';
      const driverNeeded = body['driverNeeded'] === true;
      const specialNote =
        typeof body['specialNote'] === 'string' ? body['specialNote'].trim().slice(0, 500) : '';

      if (!isValidObjectId(carId)) {
        res.status(400).json({ error: 'Invalid vehicle identifier.' });
        return;
      }
      if (!DATE_REGEX.test(startDate) || !DATE_REGEX.test(endDate)) {
        res.status(400).json({ error: 'Valid pickup and return dates (YYYY-MM-DD) are required.' });
        return;
      }

      const start = new Date(`${startDate}T00:00:00.000Z`);
      const end = new Date(`${endDate}T00:00:00.000Z`);
      const todayUtc = new Date();
      todayUtc.setUTCHours(0, 0, 0, 0);

      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        res.status(400).json({ error: 'Invalid booking date values.' });
        return;
      }
      if (start < todayUtc) {
        res.status(400).json({ error: 'Pickup date cannot be in the past.' });
        return;
      }
      if (end < start) {
        res.status(400).json({ error: 'Return date must be on or after pickup date.' });
        return;
      }

      const car = await db.getCarById(carId);
      if (!car) {
        res.status(404).json({ error: 'Vehicle not found.' });
        return;
      }
      if (car.availability !== 'Available') {
        res.status(400).json({ error: 'This vehicle is currently unavailable for booking.' });
        return;
      }

      const hasConflict = await db.hasOverlappingBooking(carId, startDate, endDate);
      if (hasConflict) {
        res.status(409).json({
          error: 'This vehicle already has a confirmed reservation overlapping those dates.',
        });
        return;
      }

      // Calculate total strictly on the server from verified DB car price
      const diffMs = Math.max(end.getTime() - start.getTime(), 86400000);
      const totalDays = Math.max(1, Math.round(diffMs / 86400000));
      const driverFee = driverNeeded ? DRIVER_FEE_PER_DAY * totalDays : 0;
      const totalPrice = Math.round((car.dailyPrice * totalDays + driverFee) * 100) / 100;

      const user = req.authUser!;
      const booking = await db.createBooking({
        carId: car._id,
        carName: car.name,
        carImage: car.image,
        carType: car.type,
        pickupLocation: car.pickupLocation,
        userId: user._id,
        userName: user.name,
        userEmail: user.email,
        startDate,
        endDate,
        totalDays,
        dailyPrice: car.dailyPrice,
        driverNeeded,
        driverFee,
        totalPrice,
        specialNote: specialNote || undefined,
      });

      res.status(201).json({ booking });
    } catch (err) {
      console.error('Create booking error:', err);
      res.status(500).json({ error: 'Failed to create reservation.' });
    }
  });

  // PATCH /api/bookings/:id/cancel (Protected: owner-only cancellation)
  router.patch(
    '/api/bookings/:id/cancel',
    requireAuth,
    requireCsrfProtection,
    async (req: AuthenticatedRequest, res) => {
      try {
        const id = String(req.params['id'] || '');
        if (!isValidObjectId(id)) {
          res.status(404).json({ error: 'Booking record not found.' });
          return;
        }

        const result = await db.cancelBooking(id, req.authUser!._id);
        if (result.status === 'not_found') {
          res.status(404).json({ error: 'Booking record not found.' });
          return;
        }
        if (result.status === 'forbidden') {
          res.status(403).json({ error: 'Forbidden: You can only cancel your own reservations.' });
          return;
        }
        if (result.status === 'already_cancelled') {
          res.status(400).json({ error: 'This reservation has already been cancelled.' });
          return;
        }

        res.json({ booking: result.booking });
      } catch (err) {
        console.error('Cancel booking error:', err);
        res.status(500).json({ error: 'Failed to cancel reservation.' });
      }
    }
  );

  return router;
}

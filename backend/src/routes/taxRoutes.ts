import { Router } from 'express';
import { getActiveTaxes, getAllTaxes, createTax, updateTaxStatus } from '../modules/seller/controllers/taxController';
import { authenticate, requireUserType } from '../middleware/auth';

const router = Router();

// Publicly available within the app for calculation if needed,
// but requires auth
router.use(authenticate);

// Get active taxes for selection
router.get('/active', getActiveTaxes);

// Get all taxes for management
router.get('/', getAllTaxes);

// Global tax mutations are Admin-only
router.post('/', requireUserType('Admin'), createTax);

// Update tax status (Admin-only)
router.patch('/:id/status', requireUserType('Admin'), updateTaxStatus);

export default router;

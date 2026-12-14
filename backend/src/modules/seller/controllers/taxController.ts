import { Request, Response } from "express";
import Tax from "../../../models/Tax";
import { asyncHandler } from "../../../utils/asyncHandler";

/**
 * Get all active tax rates
 */
export const getActiveTaxes = asyncHandler(
  async (_req: Request, res: Response) => {
    const taxes = await Tax.find({ status: "Active" }).sort({ name: 1 });

    return res.status(200).json({
      success: true,
      data: taxes,
    });
  }
);

/**
 * Get all taxes (for management)
 */
export const getAllTaxes = asyncHandler(
  async (_req: Request, res: Response) => {
    const taxes = await Tax.find().sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      data: taxes,
    });
  }
);

/**
 * Create a new tax rate (Admin only usually, but providing for setup)
 */
export const createTax = asyncHandler(async (req: Request, res: Response) => {
  const { name, percentage, rate, status } = req.body;

  // Support both 'percentage' and 'rate' field names for backward compatibility
  // `??` (not `||`) so that a 0% tax rate is accepted
  const rawPercentage = percentage ?? rate;

  if (!name || rawPercentage === undefined || rawPercentage === null || rawPercentage === "") {
    return res.status(400).json({
      success: false,
      message: "Tax name and percentage are required",
    });
  }

  const taxPercentage = Number(rawPercentage);
  if (!Number.isFinite(taxPercentage) || taxPercentage < 0 || taxPercentage > 100) {
    return res.status(400).json({
      success: false,
      message: "Tax percentage must be a number between 0 and 100",
    });
  }

  const tax = await Tax.create({
    name,
    percentage: taxPercentage,
    status: status || "Active",
  });

  return res.status(201).json({
    success: true,
    message: "Tax rate created successfully",
    data: tax,
  });
});

/**
 * Update tax status
 */
export const updateTaxStatus = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { isActive, status } = req.body;

    // Support both isActive (boolean) and status (string) for backward compatibility
    const newStatus = status || (isActive ? "Active" : "Inactive");

    const tax = await Tax.findByIdAndUpdate(
      id,
      { status: newStatus },
      { new: true }
    );

    if (!tax) {
      return res.status(404).json({ success: false, message: "Tax not found" });
    }

    return res.status(200).json({
      success: true,
      message: "Tax status updated successfully",
      data: tax,
    });
  }
);

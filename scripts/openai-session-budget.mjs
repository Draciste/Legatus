// Preserve invalid and over-limit observations even after an apparently successful turn.
export function recordSessionBudget(receipt, session, requested) {
    const control = session?.spend_control;
    if (!control && requested === undefined) return;
    const limit = control?.limit;
    const consumed = control?.consumed;
    const expected = requested?.limit ?? null;
    const reported = limit === null || (Number.isSafeInteger(limit) && limit > 0);
    receipt.sessionBudget = { currency: 'USD', unit: 'cents',
        ...(requested !== undefined ? { requestedLimit: expected,
            verification: reported ? (limit === expected ? 'matched' : 'mismatch') : 'not-reported' } : {}),
        ...(reported ? { limit } : {}),
        ...(consumed === null || (Number.isSafeInteger(consumed) && consumed >= 0) ? { consumed } : {}),
        consumptionState: consumed == null ? 'not-reported' :
            !Number.isSafeInteger(consumed) || consumed < 0 ? 'invalid' :
            reported && limit !== null && consumed > limit ? 'over-limit' : 'reported',
        consumption: 'provider-best-effort' };
    if (['mismatch','not-reported'].includes(receipt.sessionBudget.verification) ||
        ['invalid','over-limit'].includes(receipt.sessionBudget.consumptionState)) {
        // Keep the first conflict even after a later snapshot or a valid verdict.
        receipt.sessionBudgetReview ??= { ...receipt.sessionBudget };
        receipt.nextStep = 'review';
    }
}

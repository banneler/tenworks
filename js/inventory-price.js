/**
 * Proposal lines should use a sell price when the inventory row has one.
 * This database only stores cost_per_unit (no sell column, no material markup).
 * Callers still check sell fields so a future column is picked up from select('*')
 * without a migration in this change.
 */
const SELL_FIELDS = ['sell_price', 'unit_price', 'price_per_unit', 'list_price', 'price'];

export function inventoryLinePrice(item) {
    if (!item || typeof item !== 'object') {
        return { amount: '', source: 'none', label: '' };
    }
    for (const field of SELL_FIELDS) {
        const raw = item[field];
        if (raw == null || raw === '') continue;
        const amount = Number(raw);
        if (!Number.isFinite(amount)) continue;
        return { amount: String(amount), source: 'sell', label: 'Sell', field };
    }
    if (item.cost_per_unit != null && item.cost_per_unit !== '') {
        const amount = Number(item.cost_per_unit);
        if (Number.isFinite(amount)) {
            return { amount: String(amount), source: 'cost', label: 'Cost', field: 'cost_per_unit' };
        }
    }
    return { amount: '', source: 'none', label: '' };
}

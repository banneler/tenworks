/**
 * Proposal lines prefer sell_price (then other sell columns) and label that Sell.
 * cost_per_unit is the fallback and is labeled Cost.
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

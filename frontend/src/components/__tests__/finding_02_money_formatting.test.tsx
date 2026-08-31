/**
 * §2 (frontend half) - RevenueSummary re-rounds an already-drifted float
 * and mixes browser-locale number formatting with a manually concatenated
 * currency code (`{data.currency} {number}`). The backend now serialises
 * `total_revenue` as a decimal STRING, and the fix is to format it with
 * `Intl.NumberFormat(locale, { style: 'currency', currency: data.currency })`
 * without any intermediate `Math.round`.
 *
 * See FINDINGS.md §2 and IMPLEMENTATION_PLAN.md (L3 section).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../../lib/secureApi', () => ({
    SecureAPI: {
        getDashboardSummary: vi.fn(),
    },
}));

import { RevenueSummary } from '../RevenueSummary';
import { SecureAPI } from '../../lib/secureApi';

function mockRevenue(overrides: Partial<{ total_revenue: string; currency: string; property_id: string; reservations_count: number }>) {
    (SecureAPI.getDashboardSummary as any).mockResolvedValue({
        property_id: 'prop-001',
        total_revenue: '2250.000',
        currency: 'USD',
        reservations_count: 4,
        ...overrides,
    });
}

describe('finding 2: money is formatted, not re-rounded, in the display layer', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('test_finding_02_string_total_revenue_is_formatted_via_Intl_not_manual_concatenation', async () => {
        mockRevenue({ total_revenue: '2250.000', currency: 'USD' });

        render(<RevenueSummary propertyId="prop-001" />);

        await waitFor(() => expect(screen.getByText(/\$2,250\.00/)).toBeInTheDocument());
        // The old implementation rendered `{data.currency} {number}`, i.e. the
        // literal ISO code as text next to the amount. That string must be gone.
        expect(screen.queryByText(/USD\s+2,250\.00/)).not.toBeInTheDocument();
    });

    it('test_finding_02_three_decimal_value_is_rounded_correctly_not_truncated', async () => {
        // total_revenue carries 3 decimal places (NUMERIC(10,3) on the backend).
        // 2250.999 must round up to the next cent/dollar, not be truncated to
        // 2250.99 or 2250.00.
        mockRevenue({ total_revenue: '2250.999', currency: 'USD' });

        render(<RevenueSummary propertyId="prop-001" />);

        await waitFor(() => expect(screen.getByText(/\$2,251\.00/)).toBeInTheDocument());
    });

    it('test_finding_02_currency_symbol_comes_from_data_currency_not_hardcoded_usd', async () => {
        mockRevenue({ total_revenue: '100.000', currency: 'EUR' });

        render(<RevenueSummary propertyId="prop-001" />);

        await waitFor(() => expect(screen.getByText(/€/)).toBeInTheDocument());
        expect(screen.queryByText(/USD/)).not.toBeInTheDocument();
    });

    it('test_finding_02_european_ambient_locale_does_not_produce_comma_decimal_on_a_dollar_amount', async () => {
        // Simulate a European-locale browser: the old code called
        // `displayTotal.toLocaleString(undefined, ...)`, which is driven by the
        // *viewer's* ambient locale. Patch Number.prototype.toLocaleString to
        // behave the way it would under a French/German locale (comma decimal)
        // so this test does not depend on the CI machine's actual ICU locale.
        const original = Number.prototype.toLocaleString;
        Number.prototype.toLocaleString = function (...args: any[]) {
            return (original.apply(this, args as any) as string).replace('.', ',');
        };

        try {
            mockRevenue({ total_revenue: '100.000', currency: 'USD' });

            render(<RevenueSummary propertyId="prop-001" />);

            await waitFor(() => expect(screen.getByText(/\$100\.00/)).toBeInTheDocument());
            // A dollar amount must never show a comma decimal separator, no
            // matter what the viewer's browser locale does to Number.toLocaleString.
            expect(screen.queryByText(/\$100,00/)).not.toBeInTheDocument();
            expect(screen.queryByText(/USD\s+100,00/)).not.toBeInTheDocument();
        } finally {
            Number.prototype.toLocaleString = original;
        }
    });
});

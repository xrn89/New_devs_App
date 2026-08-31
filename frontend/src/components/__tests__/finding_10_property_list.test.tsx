/**
 * §10 (frontend half) - Dashboard.tsx used to declare a module-level
 * `PROPERTIES` constant showing tenant-a's property names to every tenant,
 * including two properties (`prop-002`, `prop-003`) that only tenant-a owns.
 * The fix loads the selector from `GET /api/v1/properties`, which the
 * backend now scopes to the caller's tenant.
 *
 * See FINDINGS.md §10 and IMPLEMENTATION_PLAN.md (L3 section).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../../lib/secureApi', () => ({
    SecureAPI: {
        getPropertiesList: vi.fn(),
        getDashboardSummary: vi.fn().mockResolvedValue({
            property_id: 'prop-001',
            total_revenue: '0.000',
            currency: 'USD',
            reservations_count: 0,
        }),
    },
}));

import Dashboard from '../Dashboard';
import { SecureAPI } from '../../lib/secureApi';

const TENANT_B_PROPERTIES = [
    { id: 'prop-001', name: 'Mountain Lodge Beta', timezone: 'America/Los_Angeles' },
    { id: 'prop-004', name: 'Lakeside Cottage', timezone: 'America/Denver' },
    { id: 'prop-005', name: 'Urban Loft Modern', timezone: 'America/Chicago' },
];

describe('finding 10: property selector is fetched, not hardcoded', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('test_finding_10_renders_properties_from_the_properties_endpoint', async () => {
        (SecureAPI.getPropertiesList as any).mockResolvedValue(TENANT_B_PROPERTIES);

        render(<Dashboard />);

        await waitFor(() => expect(SecureAPI.getPropertiesList).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByRole('combobox')).toBeInTheDocument());

        const options = screen.getAllByRole('option').map((o) => o.textContent);
        expect(options).toEqual(['Mountain Lodge Beta', 'Lakeside Cottage', 'Urban Loft Modern']);
    });

    it('test_finding_10_tenant_b_prop_001_is_named_mountain_lodge_beta_not_beach_house_alpha', async () => {
        (SecureAPI.getPropertiesList as any).mockResolvedValue(TENANT_B_PROPERTIES);

        render(<Dashboard />);

        await waitFor(() => expect(screen.getByText('Mountain Lodge Beta')).toBeInTheDocument());
        expect(screen.queryByText('Beach House Alpha')).not.toBeInTheDocument();
    });

    it('test_finding_10_tenant_b_never_sees_prop_002_or_prop_003', async () => {
        (SecureAPI.getPropertiesList as any).mockResolvedValue(TENANT_B_PROPERTIES);

        render(<Dashboard />);

        await waitFor(() => expect(screen.getAllByRole('option').length).toBe(3));
        expect(screen.queryByText('City Apartment Downtown')).not.toBeInTheDocument();
        expect(screen.queryByText('Country Villa Estate')).not.toBeInTheDocument();
    });

    it('test_finding_10_shows_a_loading_state_before_properties_arrive', async () => {
        let resolveProperties: (value: typeof TENANT_B_PROPERTIES) => void = () => {};
        (SecureAPI.getPropertiesList as any).mockReturnValue(
            new Promise((resolve) => {
                resolveProperties = resolve;
            })
        );

        render(<Dashboard />);

        expect(screen.getByRole('status')).toHaveTextContent(/loading/i);

        resolveProperties(TENANT_B_PROPERTIES);
        await waitFor(() => expect(screen.getByRole('combobox')).toBeInTheDocument());
    });

    it('test_finding_10_shows_an_error_state_when_the_properties_request_fails', async () => {
        (SecureAPI.getPropertiesList as any).mockRejectedValue(new Error('network down'));

        render(<Dashboard />);

        await waitFor(() => expect(screen.getByText(/failed to load properties/i)).toBeInTheDocument());
        expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    });
});

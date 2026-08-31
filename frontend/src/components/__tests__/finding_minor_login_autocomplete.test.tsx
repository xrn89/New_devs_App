/**
 * Minor — LoginPage email/password inputs have no `autocomplete` attribute,
 * so Chrome logs "Input elements should have autocomplete attributes
 * (suggested: 'current-password')" on every login.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
}));

vi.mock('../../contexts/AuthContext.new', () => ({
  useAuth: mocks.useAuth,
}));

import LoginPage from '../LoginPage';

describe('finding minor - login autocomplete attributes', () => {
  it('test_finding_minor_email_and_password_inputs_carry_autocomplete_attributes', () => {
    mocks.useAuth.mockReturnValue({
      user: null,
      signIn: vi.fn(),
    });

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );

    const emailInput = screen.getByPlaceholderText('you@example.com');
    const passwordInput = screen.getByPlaceholderText('••••••••');

    expect(emailInput).toHaveAttribute('autocomplete', 'username');
    expect(passwordInput).toHaveAttribute('autocomplete', 'current-password');
  });
});

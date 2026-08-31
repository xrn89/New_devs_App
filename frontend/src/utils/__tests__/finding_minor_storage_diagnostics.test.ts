/**
 * Minor issue (FINDINGS.md "Minor issues" table,
 * `frontend/src/utils/localStorage*`): `App.tsx` called the deprecated
 * `getStorageInfo()` on every app load, which itself delegates to
 * `LocalStorageManager.getStorageInfo()` - two independent
 * `console.warn('[LocalStorageManager] DEPRECATED: getStorageInfo() ...')`
 * calls per load, one from each layer.
 *
 * Fix: `App.tsx` now calls `storageManager.getDiagnostics()` directly
 * (the replacement API), which never routes through the deprecated
 * wrapper. This suite pins that the normal load path is silent, and that
 * the data returned to the caller is the equivalent of what the old API
 * exposed for the same purpose (App.tsx only ever logs it).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storageManager } from '../localStorageManager';
import { getStorageInfo } from '../localStorageManager';

describe('minor: getStorageInfo() deprecation warning migrated to getDiagnostics()', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('test_minor_storage_normal_load_path_emits_no_deprecation_warning', () => {
        const warnSpy = vi.spyOn(console, 'warn');

        // This is what App.tsx's startup effect now does.
        const storageInfo = storageManager.getDiagnostics();
        // eslint-disable-next-line no-console
        console.log('LocalStorage initialized:', storageInfo);

        const deprecationWarned = warnSpy.mock.calls.some(
            (args) =>
                typeof args[0] === 'string' &&
                args[0].includes('[LocalStorageManager] DEPRECATED: getStorageInfo()')
        );
        expect(deprecationWarned).toBe(false);
    });

    it('test_minor_storage_old_api_still_warns_exactly_when_called_directly', () => {
        // Guards against the migration silently deleting the deprecation
        // notice rather than routing App.tsx away from it: anyone who still
        // calls the legacy function directly must still be warned.
        const warnSpy = vi.spyOn(console, 'warn');

        getStorageInfo();

        const deprecationWarnings = warnSpy.mock.calls.filter(
            (args) =>
                typeof args[0] === 'string' &&
                args[0].includes('[LocalStorageManager] DEPRECATED: getStorageInfo()')
        );
        expect(deprecationWarnings.length).toBeGreaterThan(0);
    });

    it('test_minor_storage_migrated_call_site_returns_equivalent_data', () => {
        localStorage.setItem('some-app-key', 'x'.repeat(100));

        const legacy = getStorageInfo();
        const migrated = storageManager.getDiagnostics();

        // Same underlying storage, read through both APIs: item count and
        // approximate size must agree (App.tsx only ever logs these fields).
        expect(migrated.item_count).toBe(legacy.itemCount);
        expect(migrated.total_size).toBe(legacy.approximateSize);
    });
});

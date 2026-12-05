import { describe, expect, it } from 'vitest';
import { accessOf, homeFor } from './access';

const m = (organisationId: string, organisationType: string, organisationStatus: string, status = 'active', role = 'org_manager') =>
  ({ organisationId, organisationName: organisationId, organisationType, organisationStatus, role, status });
const home = (platformRoles: string[], memberships: ReturnType<typeof m>[] = []) => homeFor(accessOf({ platformRoles, memberships }));

describe('where a person lands after logging in (D-172)', () => {
  it('sends each role to its own workspace', () => {
    expect(home(['sazo_reviewer'])).toBe('/admin');
    expect(home([], [m('d1', 'dealer', 'approved')])).toBe('/dealer/d1/dashboard');
    expect(home(['broker'])).toBe('/broker');
    expect(home([], [m('d2', 'dealer', 'pending_verification')])).toBe('/dealer/d2');
    expect(home([], [m('g1', 'garage', 'approved', 'active', 'mechanic')])).toBe('/open-app?for=garage');
    expect(home([], [m('i1', 'inspection_centre', 'approved')])).toBe('/open-app?for=inspect');
    expect(home([], [m('g2', 'garage', 'pending_verification')])).toBe('/business/g2');
    expect(home([])).toBe('/');
    // A broker waiting for SAZO's check lands on the application, which says SAZO is checking the ID.
    expect(homeFor({ ...accessOf({ platformRoles: [], memberships: [] }), brokerApplying: true })).toBe('/become-a-broker');
    expect(homeFor({ ...accessOf({ platformRoles: [], memberships: [m('d2', 'dealer', 'pending_verification')] }), brokerApplying: true })).toBe('/dealer/d2');
  });
  it('picks one when a person has several roles: staff, approved dealer, broker, waiting dealer, workshop', () => {
    expect(home(['broker', 'sazo_admin'], [m('d1', 'dealer', 'approved')])).toBe('/admin');
    expect(home(['broker'], [m('d1', 'dealer', 'approved')])).toBe('/dealer/d1/dashboard');
    expect(home(['broker'], [m('d2', 'dealer', 'pending_verification'), m('g1', 'garage', 'approved')])).toBe('/broker');
  });
  it('ignores businesses that were rejected or suspended, and memberships that ended', () => {
    expect(home([], [m('d1', 'dealer', 'suspended'), m('d3', 'dealer', 'rejected')])).toBe('/');
    expect(home([], [m('d1', 'dealer', 'approved', 'removed')])).toBe('/');
    expect(home(['broker'], [m('d1', 'dealer', 'suspended')])).toBe('/broker');
  });
});

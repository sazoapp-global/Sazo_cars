// What a person does at a business, in words, and what they may see (D-194: Finance sees all the dealer's money).
export const ROLE_LABEL: Record<string, string> = { org_manager: 'Manager', org_staff: 'Sales', org_finance: 'Finance' };
export const roleLabel = (role: string | undefined) => (role ? ROLE_LABEL[role] ?? 'Staff' : 'Staff');
/** Managers and finance see and record all of a dealer's money: every sale's payments, savings and refunds. */
export const seesMoney = (role: string | undefined) => role === 'org_manager' || role === 'org_finance';

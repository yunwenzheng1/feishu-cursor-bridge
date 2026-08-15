export type WhitelistEntry = { openId?: string; employeeId?: string; name?: string };
export type UserIds = { openId?: string; employeeId?: string };

export function isWhitelisted(list: WhitelistEntry[], user: UserIds): boolean {
  return list.some(
    (e) =>
      (user.openId && e.openId && e.openId === user.openId) ||
      (user.employeeId && e.employeeId && e.employeeId === user.employeeId)
  );
}

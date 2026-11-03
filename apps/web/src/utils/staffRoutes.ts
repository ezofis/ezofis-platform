/**
 * The staff console is for EZOFIS platform staff, who never go through a customer's AP setup wizard. Everywhere that
 * locks navigation to the dashboard until that wizard is done must leave this path alone. The API decides who may use it.
 */
export const isStaffPath = (pathname: string) =>
  pathname === '/staff' || pathname.startsWith('/staff/')

import type { TemplateModule } from '@/api/v6/templates'
import authUserStore from '@/stores/authUserStore'
import {
  isPermissionVisible,
  isTenantAdminRole,
} from '@/utils/sessionPermissions'

/** What the + in the filter bar does: `ai` is set only where the module has an AI builder as well as the manual one. */
export interface NewActions {
  manual: () => void
  ai?: () => void
}

/** The permission key each module already uses to show its create / settings entry. */
const CREATE_PERMISSION_KEY: Record<
  Exclude<TemplateModule, 'agents'>,
  string
> = {
  folders: 'folder-create',
  forms: 'form',
  tables: 'settings',
  workflows: 'workflow',
}

/**
 * Whether the person may create in the module. Tenant admins always; everyone else by the same session permission
 * the module's create entry uses. Agents pass their own `can('create')` result as `agentsCanCreate`.
 */
export const useCanCreateInModule = (
  module: TemplateModule,
  agentsCanCreate = false,
): boolean => {
  const session = authUserStore((state) => state.session)
  if (isTenantAdminRole(session?.role)) return true
  if (module === 'agents') return agentsCanCreate
  return isPermissionVisible(
    CREATE_PERMISSION_KEY[module],
    session?.permissionKeys,
    session?.role,
  )
}

/** Material icon names used by the templates, as app icons. */
const ICONS: Record<string, string> = {
  account_balance: 'tabler:building-bank',
  badge: 'tabler:id-badge-2',
  calculate: 'tabler:calculator',
  credit_card: 'tabler:credit-card',
  description: 'tabler:file-description',
  domain_add: 'tabler:building-plus',
  fact_check: 'tabler:checklist',
  folder_special: 'tabler:folder-star',
  gavel: 'tabler:gavel',
  handshake: 'tabler:heart-handshake',
  inventory: 'tabler:packages',
  inventory_2: 'tabler:package',
  mark_email_read: 'tabler:mail-opened',
  policy: 'tabler:shield-check',
  qr_code_2: 'tabler:qrcode',
  receipt: 'tabler:receipt',
  receipt_long: 'tabler:receipt-2',
  request_quote: 'tabler:file-dollar',
  schedule: 'tabler:clock',
  shopping_bag: 'tabler:shopping-bag',
  shopping_cart_checkout: 'tabler:shopping-cart-check',
  storefront: 'tabler:building-store',
  support_agent: 'tabler:headset',
  verified_user: 'tabler:user-check',
  view_column: 'tabler:columns-3',
}

/** The icon keys a template card can use, for the staff console's icon picker.
 */
export const TEMPLATE_ICON_KEYS = Object.keys(ICONS)

export const templateIcon = (name: string) => ICONS[name] ?? 'tabler:template'

export const templatesQueryKey = (module: TemplateModule) => [
  'system-templates',
  module,
]

import {
  FolderInput,
  KeyRound,
  Plug,
  ServerCog,
  ShieldCheck,
  Target,
  User,
  Users,
  type LucideIcon,
} from '@lucide/vue'

import { isDesktopApp } from '@/services/runtime'

/**
 * One entry in the settings sidebar. Each zone is a nested child route under
 * `/settings`, so the sidebar, the index redirect, and the route table all read
 * from this single list.
 *
 * @property name - Target child route name.
 * @property labelKey - i18n key for the sidebar label.
 * @property icon - Lucide icon component.
 * @property adminOnly - Whether the zone is restricted to administrators.
 * @property accountManagement - Whether the zone manages accounts or sign-in, which the desktop app has none of.
 */
export interface SettingsZone {
  name: string
  labelKey: string
  icon: LucideIcon
  adminOnly: boolean
  accountManagement?: boolean
}

/**
 * The settings zones, in sidebar order. New zones (profile, security, …) are
 * added here and as matching child routes; the sidebar and redirect pick them
 * up automatically.
 */
export const SETTINGS_ZONES: readonly SettingsZone[] = [
  {
    name: 'settings-users',
    labelKey: 'settings.nav.users',
    icon: Users,
    adminOnly: true,
    accountManagement: true,
  },
  {
    name: 'settings-idp',
    labelKey: 'settings.nav.idp',
    icon: KeyRound,
    adminOnly: true,
    accountManagement: true,
  },
  { name: 'settings-server', labelKey: 'settings.nav.server', icon: ServerCog, adminOnly: true },
  { name: 'settings-profile', labelKey: 'settings.nav.profile', icon: User, adminOnly: false },
  { name: 'settings-goals', labelKey: 'settings.nav.goals', icon: Target, adminOnly: false },
  {
    name: 'settings-security',
    labelKey: 'settings.nav.security',
    icon: ShieldCheck,
    adminOnly: false,
  },
  {
    name: 'settings-integrations',
    labelKey: 'settings.nav.integrations',
    icon: Plug,
    adminOnly: false,
  },
  {
    name: 'settings-import',
    labelKey: 'settings.nav.import',
    icon: FolderInput,
    adminOnly: false,
  },
]

/**
 * Returns the zones a user may open, filtering admin-only zones for non-admins and, in the desktop
 * app, the zones that manage accounts or sign-in.
 *
 * @param isAdmin - Whether the current user is an administrator.
 * @returns The accessible settings zones, in sidebar order.
 */
export function accessibleSettingsZones(isAdmin: boolean): SettingsZone[] {
  const desktop = isDesktopApp()
  return SETTINGS_ZONES.filter(
    (zone) => (!zone.adminOnly || isAdmin) && !(desktop && zone.accountManagement),
  ).map((zone) =>
    desktop && zone.name === 'settings-security'
      ? { ...zone, labelKey: 'settings.nav.apiKeys', icon: KeyRound }
      : zone,
  )
}

<script setup lang="ts">
import { computed } from 'vue'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  Activity,
  Bike,
  Calendar,
  FolderInput,
  Gauge,
  Heart,
  LogOut,
  Search,
  Settings,
  User,
} from '@lucide/vue'

import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import AppFooter from '@/components/layout/AppFooter.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import MobileList from '@/components/mobile/MobileList.vue'
import MobileListItem from '@/components/mobile/MobileListItem.vue'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAuthStore } from '@/features/auth/stores/auth'
import { useSignOut } from '@/features/auth/composables/useSignOut'
import { useUpdateCheck } from '@/features/core/composables/useUpdateCheck'
import { hasSignIn } from '@/services/runtime'

const { t } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const { signOut } = useSignOut()
const { data: currentUser } = useCurrentUser()
const { updateAvailable, latestVersion } = useUpdateCheck()
const canSignOut = hasSignIn()

/**
 * The current user's public profile page. Falls back to profile settings while
 * the user record is still loading so the link target is always valid.
 */
const profileRoute = computed<RouteLocationRaw>(() =>
  currentUser.value
    ? { name: 'user', params: { id: currentUser.value.id } }
    : { name: 'settings-profile' },
)

/** Menu groups: each renders as one grouped iOS list. */
const groups = computed(() => [
  [{ key: 'search', to: { name: 'search' }, label: t('nav.search'), icon: Search }],
  [
    { key: 'activities', to: { name: 'activities' }, label: t('nav.activities'), icon: Activity },
    { key: 'summary', to: { name: 'summary' }, label: t('nav.summary'), icon: Calendar },
    { key: 'training', to: { name: 'training' }, label: t('nav.training'), icon: Gauge },
  ],
  [
    { key: 'gears', to: { name: 'gears' }, label: t('nav.gear'), icon: Bike },
    { key: 'health', to: { name: 'health' }, label: t('nav.health'), icon: Heart },
  ],
  [
    {
      key: 'import',
      to: { name: 'settings-import' },
      label: t('nav.importData'),
      icon: FolderInput,
    },
    { key: 'settings', to: { name: 'settings' }, label: t('nav.settings'), icon: Settings },
    { key: 'profile', to: profileRoute.value, label: t('nav.profile'), icon: User },
  ],
])

/**
 * Follows a menu row with the router, keeping the real href on the row so it
 * still reads and works as a link.
 *
 * @param event - The row click.
 * @param to - The row's destination.
 */
function follow(event: MouseEvent, to: RouteLocationRaw): void {
  event.preventDefault()
  void router.push(to)
}
</script>

<template>
  <!--
    Mobile-only "Menu" destination reached from the bottom navigation. Mirrors
    the v1 MenuMobileView: stacked, full-width, touch-friendly groups (Search;
    Activities/Summary; Gear/Health; Settings/Profile; Logout) plus the footer (which is
    hidden in the main shell on small screens).
  -->
  <section class="flex flex-col gap-3">
    <h1 class="text-page-title">
      {{ t('nav.menu') }}
    </h1>

    <template v-if="auth.isAuthenticated">
      <MobileList v-for="(group, index) in groups" :key="index">
        <MobileListItem
          v-for="item in group"
          :key="item.key"
          :title="item.label"
          :href="router.resolve(item.to).href"
          @click="follow($event, item.to)"
        >
          <template #media>
            <component :is="item.icon" class="size-5 text-muted-foreground" aria-hidden="true" />
          </template>
          <template v-if="item.key === 'settings' && updateAvailable" #after>
            <Badge
              variant="secondary"
              class="border-warning/30 bg-warning/10 text-warning"
              :title="
                latestVersion
                  ? t('nav.updateAvailableTitle', { version: latestVersion })
                  : t('nav.updateAvailable')
              "
            >
              {{ t('nav.updateAvailable') }}
            </Badge>
          </template>
        </MobileListItem>
      </MobileList>

      <!-- Preferences -->
      <div class="flex flex-col">
        <p class="mb-1 px-1 text-caption">
          {{ t('nav.preferences') }}
        </p>
        <Card padding="none" class="flex items-center justify-between gap-3 px-4 py-3">
          <LocaleSwitcher />
          <ThemeToggle />
        </Card>
      </div>

      <!-- Session -->
      <Button v-if="canSignOut" variant="destructive" class="w-full" @click="signOut">
        <LogOut class="size-4" />
        <span>{{ t('nav.logout') }}</span>
      </Button>
    </template>

    <AppFooter />
  </section>
</template>

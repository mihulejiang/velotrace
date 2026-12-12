<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute, type RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Heart, LogOut, Search, Settings, Wrench } from '@lucide/vue'

import ThemeToggle from '@/components/ThemeToggle.vue'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import AppLogo from '@/components/AppLogo.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import {
  isNavActive,
  navTarget,
  quickSearchTarget,
  useNavigation,
} from '@/composables/useNavigation'
import { useSignOut } from '@/features/auth/composables/useSignOut'
import { useAuthStore } from '@/features/auth/stores/auth'
import { useUpdateCheck } from '@/features/core/composables/useUpdateCheck'
import { cn } from '@/lib/utils'
import { hasSignIn } from '@/services/runtime'

const { t } = useI18n()
const { config } = useAppConfig()
const { primaryLinks } = useNavigation()
const auth = useAuthStore()
const { signOut } = useSignOut()
const { data: currentUser } = useCurrentUser()
const route = useRoute()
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
</script>

<template>
  <header
    class="sticky top-0 z-40 border-b border-border bg-background/75 pt-safe backdrop-blur-md backdrop-saturate-150"
  >
    <div class="mx-auto flex h-14 w-full max-w-app items-center gap-3 px-3 lg:px-4 2xl:px-6">
      <!-- Brand -->
      <RouterLink
        :to="{ name: 'home' }"
        class="flex items-center gap-2 font-medium text-foreground"
      >
        <AppLogo width="24" height="24" alt="" class="size-6" />
        <span>{{ config.branding.appName }}</span>
      </RouterLink>

      <!-- Primary nav (desktop, authenticated) -->
      <nav
        v-if="primaryLinks.length"
        :aria-label="t('nav.primary')"
        class="ms-2 hidden items-center gap-1 lg:flex"
      >
        <RouterLink
          v-for="link in primaryLinks"
          :key="link.name"
          :to="navTarget(link, route)"
          :class="
            cn(
              'flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
              isNavActive(link.name, route.name)
                ? 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:text-accent-foreground',
            )
          "
        >
          <component :is="link.icon" class="size-4" aria-hidden="true" />
          <span>{{ link.label }}</span>
        </RouterLink>
      </nav>

      <!-- Right-aligned controls -->
      <div class="ms-auto flex items-center gap-2">
        <div class="hidden items-center gap-2 lg:flex">
          <RouterLink
            v-if="auth.isAuthenticated"
            :to="quickSearchTarget(route)"
            class="flex items-center gap-2 rounded-full border border-border bg-muted/50 px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground xl:min-w-36"
          >
            <Search class="size-4" aria-hidden="true" />
            {{ t('nav.search') }}
          </RouterLink>
          <RouterLink
            v-if="auth.isAuthenticated"
            :to="{ name: 'gears' }"
            :title="t('nav.gear')"
            :aria-label="t('nav.gear')"
            class="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            active-class="bg-accent"
          >
            <Wrench class="size-4" aria-hidden="true" />
          </RouterLink>
          <LocaleSwitcher compact />
          <ThemeToggle />
        </div>

        <!-- User menu (the navbar only renders for authenticated users) -->
        <DropdownMenu v-if="auth.isAuthenticated">
          <DropdownMenuTrigger
            class="hidden cursor-pointer list-none items-center gap-2 rounded-input px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 lg:flex"
            :aria-label="t('nav.userMenu')"
          >
            <UserAvatar :src="currentUser?.avatarUrl" :alt="currentUser?.name" />
            <span class="max-w-32 truncate"
              ><bdi>{{ currentUser?.name }}</bdi></span
            >
            <ChevronDown class="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem as-child>
              <RouterLink :to="profileRoute">
                <UserAvatar
                  :src="currentUser?.avatarUrl"
                  :alt="currentUser?.name"
                  size-class="size-4"
                />
                <span>{{ t('nav.profile') }}</span>
              </RouterLink>
            </DropdownMenuItem>
            <DropdownMenuItem as-child>
              <RouterLink :to="{ name: 'health' }">
                <Heart class="size-4" />
                <span>{{ t('nav.health') }}</span>
              </RouterLink>
            </DropdownMenuItem>
            <DropdownMenuItem as-child>
              <RouterLink :to="{ name: 'settings' }">
                <Settings class="size-4" />
                <span>{{ t('nav.settings') }}</span>
                <Badge
                  v-if="updateAvailable"
                  variant="secondary"
                  class="ms-auto border-warning/30 bg-warning/10 text-warning"
                  :title="
                    latestVersion
                      ? t('nav.updateAvailableTitle', { version: latestVersion })
                      : t('nav.updateAvailable')
                  "
                >
                  {{ t('nav.updateAvailable') }}
                </Badge>
              </RouterLink>
            </DropdownMenuItem>
            <template v-if="canSignOut">
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="signOut">
                <LogOut class="size-4" />
                <span>{{ t('nav.logout') }}</span>
              </DropdownMenuItem>
            </template>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  </header>
</template>

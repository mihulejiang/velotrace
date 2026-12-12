<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { dropQueryParam } from '@/composables/useRouteQuery'
import { MotionConfig } from 'motion-v'
import { kProvider } from 'konsta/vue'

import AppNavbar from '@/components/layout/AppNavbar.vue'
import AppBottomNav from '@/components/layout/AppBottomNav.vue'
import AppFooter from '@/components/layout/AppFooter.vue'
import ErrorBoundary from '@/components/layout/ErrorBoundary.vue'
import ToastHost from '@/components/layout/ToastHost.vue'
import { LiquidGlassDefs } from '@/components/ui/glass'
import { Card } from '@/components/ui/card'
import SessionRestoreErrorOverlay from '@/features/auth/components/SessionRestoreErrorOverlay.vue'
import { useAuthStore } from '@/features/auth/stores/auth'
import ConfigErrorOverlay from '@/features/config/components/ConfigErrorOverlay.vue'
import { useAppConfig } from '@/features/config/composables/useAppConfig'

const SearchView = defineAsyncComponent(() => import('@/features/search/views/SearchView.vue'))
const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const auth = useAuthStore()

// Set at boot when the backend host is unreachable (misconfigured
// VELOTRACE_HOST); when set, nothing else can work so we block the whole shell.
const { configError } = useAppConfig()

// Auth screens (login/signup) render bare — no navbar, footer, or bottom nav.
const showChrome = computed(() => !route.meta.bare)
const quickSearch = computed(
  () =>
    showChrome.value &&
    auth.isAuthenticated &&
    route.name !== 'search' &&
    route.query.quickSearch === '1',
)

function dismissSearch(open: boolean): void {
  if (open || !quickSearch.value) return
  // A directly opened URL may have no underlying page in this tab's history.
  if (router.options.history.state.quickSearch === true) router.back()
  else dropQueryParam(route, router, 'quickSearch')
}

// Wrap content views in the shared card container, mirroring v1. Bare screens
// (login) and cardless views (menu) supply their own surfaces and opt out.
const showCard = computed(() => showChrome.value && !route.meta.cardless)
// Immersive views (the map home) run edge to edge on phones with no top bar.
const immersive = computed(() => showChrome.value && route.meta.immersive === true)

// Hero pages keep the status bar clear over their map until the page scrolls.
const scrolled = ref(false)
function onScroll(): void {
  scrolled.value = window.scrollY > 8
}
onMounted(() => {
  onScroll()
  window.addEventListener('scroll', onScroll, { passive: true })
})
onBeforeUnmount(() => window.removeEventListener('scroll', onScroll))
const statusScrimVisible = computed(() => !route.meta.heroTop || scrolled.value)
</script>

<template>
  <ConfigErrorOverlay v-if="configError" />
  <!-- The server could not be asked about the session, so signed-in state is unknown: offer a retry. -->
  <SessionRestoreErrorOverlay v-else-if="auth.restoreFailed" />
  <!-- Spring/layout animations honour the OS "reduce motion" setting. -->
  <!-- Konsta UI (phone sheets and lists) always renders its iOS variant; colours come from the app tokens. -->
  <kProvider v-else theme="ios" :auto-theme-detection="false">
    <MotionConfig reduced-motion="user">
      <div class="flex min-h-svh flex-col bg-transparent text-foreground">
        <!-- Phones: the bottom nav carries navigation, so the logo-only top bar is dropped and
             only a blurred strip stays behind the status bar (none over full-screen maps). -->
        <AppNavbar v-if="showChrome" class="max-lg:hidden" />
        <div
          v-if="showChrome && !immersive"
          class="pointer-events-none fixed inset-x-0 top-0 z-40 h-[env(safe-area-inset-top)] bg-background/75 backdrop-blur-md backdrop-saturate-150 transition-opacity duration-200 lg:hidden"
          :class="{ 'opacity-0': !statusScrimVisible }"
          aria-hidden="true"
        />
        <!-- Phones: leave room under the content for the status bar and the floating bottom nav. -->
        <main
          class="flex flex-1 flex-col"
          :class="{
            'pb-[calc(env(safe-area-inset-bottom)+5rem)] lg:pb-0': showChrome,
            'max-lg:pt-[env(safe-area-inset-top)]': showChrome && !immersive,
          }"
        >
          <div
            class="mx-auto w-full max-w-app px-3 py-3 lg:px-4 2xl:px-6"
            :class="{ 'my-auto': !showChrome }"
          >
            <ErrorBoundary>
              <Card v-if="showCard" padding="lg">
                <RouterView />
              </Card>
              <RouterView v-else />
            </ErrorBoundary>
          </div>
        </main>
        <!-- Footer on the desktop shell only; on mobile it lives in the menu view. -->
        <AppFooter v-if="showChrome" class="hidden lg:block" />
        <AppBottomNav v-if="showChrome" />
        <Dialog :open="quickSearch" @update:open="dismissSearch">
          <DialogContent
            class="top-[max(env(safe-area-inset-top),1rem)] flex max-h-[85dvh] w-[calc(100%-1.5rem)] max-w-xl translate-y-0 flex-col gap-3 p-3 sm:top-[12dvh] sm:max-h-[76dvh] sm:p-4"
            show-close
            :close-label="t('app.close')"
            :aria-describedby="undefined"
          >
            <DialogTitle class="pe-10">{{ t('search.title') }}</DialogTitle>
            <ErrorBoundary>
              <SearchView embedded />
            </ErrorBoundary>
          </DialogContent>
        </Dialog>
        <ToastHost :below-navbar="showChrome" />
        <LiquidGlassDefs />
      </div>
    </MotionConfig>
  </kProvider>
</template>

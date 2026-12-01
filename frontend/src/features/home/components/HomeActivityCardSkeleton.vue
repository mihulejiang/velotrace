<script setup lang="ts">
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
</script>

<template>
  <!--
    Placeholder mirroring HomeActivityCard's layout (date line, title, distance, three figures, route on the
    right). Reused for both the feed's initial load and the in-progress upload placeholder so a pending
    activity keeps the feed's visual rhythm.
  -->
  <Card class="relative flex flex-col gap-3 overflow-hidden" aria-hidden="true">
    <Skeleton class="absolute inset-y-0 right-0 w-[42%] rounded-none opacity-60" />
    <Skeleton class="h-3 w-32" />
    <Skeleton class="h-5 w-48" />
    <Skeleton class="h-8 w-28" />
    <div class="grid max-w-[58%] grid-cols-3 gap-3 border-t border-(--surface-border) pt-2.5">
      <div v-for="n in 3" :key="n" class="space-y-1.5">
        <Skeleton class="h-2.5 w-10" />
        <Skeleton class="h-4 w-14" />
      </div>
    </div>
  </Card>
</template>

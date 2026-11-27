import type { Component } from 'vue'

/** One choice in the segmented control. */
export interface SegmentedOption<V extends string> {
  value: V
  label: string
  icon?: Component
}

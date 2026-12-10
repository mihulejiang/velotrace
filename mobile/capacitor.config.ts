import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'io.github.mihulejiang.velotrace',
  appName: 'VeloTrace',
  webDir: '../frontend/dist',
  android: {
    backgroundColor: '#111311',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'native',
      initialViewportFitValueHint: 'cover',
      style: 'DARK',
    },
  },
}

export default config

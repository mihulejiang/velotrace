import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'io.github.mihulejiang.velotrace',
  appName: 'VeloTrace',
  webDir: '../frontend/dist',
  backgroundColor: '#111311',
  ios: {
    backgroundColor: '#111311',
  },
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

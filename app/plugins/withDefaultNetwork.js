const { withMainApplication } = require('expo/config-plugins')

module.exports = config => withMainApplication(config, mod => {
  const src = mod.modResults.contents
  if (!src.includes('TetherDefaultNetworkChanged')) {
    const marker = 'ApplicationLifecycleDispatcher.onApplicationCreate(this)'
    if (!src.includes(marker)) throw new Error('Missing Expo application lifecycle hook')
    mod.modResults.contents = src.replace(marker, marker + `
    // Watch the default network for the process lifetime, without reading Wi-Fi identifiers.
    val manager = getSystemService(android.net.ConnectivityManager::class.java)
    manager?.registerDefaultNetworkCallback(object : android.net.ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: android.net.Network) {
        android.os.Handler(mainLooper).post {
          reactHost?.currentReactContext?.emitDeviceEvent("TetherDefaultNetworkChanged")
        }
      }
    })`)
  }
  return mod
})

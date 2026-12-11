import SwiftUI
import Capacitor

/// Registers app-local Swift plugins (`LocalStorage`, `IncomingFile`) on the Capacitor 9 bridge.
final class VeloTraceBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(LocalStoragePlugin())
        bridge?.registerPluginInstance(IncomingFilePlugin())
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        VeloTraceBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

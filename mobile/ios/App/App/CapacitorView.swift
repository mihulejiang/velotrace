import SwiftUI
import Capacitor
import WebKit

/// Registers app-local Swift plugins on the Capacitor bridge.
final class VeloTraceBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        let background = UIColor(red: 17 / 255, green: 19 / 255, blue: 17 / 255, alpha: 1)
        view.backgroundColor = background
        webView?.backgroundColor = background
        webView?.scrollView.backgroundColor = background
        bridge?.registerPluginInstance(LocalStoragePlugin())
        bridge?.registerPluginInstance(IncomingFilePlugin())
        bridge?.registerPluginInstance(VideoExportPlugin())
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        VeloTraceBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

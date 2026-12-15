import SwiftUI
import Capacitor
import WebKit

/// Open the latest app link through Vue Router once it has initialized hash history.
@MainActor
final class AppLinkRouter {
    static let shared = AppLinkRouter()
    private static let base = URL(string: "http://127.0.0.1")!
    private weak var webView: WKWebView?
    private var delivery: Task<Void, Never>?

    func attach(webView: WKWebView?) {
        self.webView = webView
    }

    func enqueue(url: URL) {
        guard let pendingPath = Self.appLinkPath(url),
              let target = try? JSONEncoder().encode("#" + pendingPath) else { return }
        delivery?.cancel()
        delivery = Task {
            let script = """
                ((targetHash) => {
                    if (location.protocol !== 'about:' && document.readyState !== 'loading' &&
                        Boolean(history.state && typeof history.state.current === 'string')) {
                        if (location.hash !== targetHash) { location.hash = targetHash; }
                        return '1';
                    }
                    return '0';
                })(\(String(decoding: target, as: UTF8.self)))
                """
            let deadline = ContinuousClock.now + .seconds(10)
            while !Task.isCancelled && ContinuousClock.now < deadline {
                if let webView, let result = try? await webView.evaluateJavaScript(script) as? String, result == "1" {
                    return
                }
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
    }

    static func appLinkPath(_ url: URL) -> String? {
        guard var link = URLComponents(url: url, resolvingAgainstBaseURL: false),
              link.scheme?.lowercased() == "velotrace", link.percentEncodedHost?.lowercased() == "open",
              link.user == nil, link.password == nil, link.port == nil else { return nil }
        // URLSearchParams treats a literal plus in the outer query as a space.
        link.percentEncodedQuery = link.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%20")
        guard let path = link.queryItems?.first(where: { $0.name == "path" })?.value,
              path.prefix(while: { $0 != "?" && $0 != "#" }).removingPercentEncoding != nil,
              let normalized = resolveAppPath(path),
              let decoded = normalized.percentEncodedPath.removingPercentEncoding,
              !decoded.contains(".."),
              let renormalized = resolveAppPath(decoded) else { return nil }
        for candidate in [normalized.percentEncodedPath, decoded, renormalized.percentEncodedPath] {
            let lower = candidate.lowercased()
            if lower == "/api" || lower.hasPrefix("/api/") { return nil }
        }
        return normalized.percentEncodedPath
            + (normalized.percentEncodedQuery.map { "?" + $0 } ?? "")
            + (normalized.percentEncodedFragment.map { "#" + $0 } ?? "")
    }

    private static func isAppPath(_ path: String) -> Bool {
        path.hasPrefix("/") && !path.hasPrefix("//") && !path.contains("\\")
            && !path.utf8.contains { $0 < 32 || $0 == 127 }
    }

    private static func resolveAppPath(_ path: String) -> URLComponents? {
        let pathname = String(path.prefix { $0 != "?" && $0 != "#" })
        // Match browser dot segments before Foundation resolves the URL, keeping empty path segments.
        let dots = pathname.replacingOccurrences(of: "%2e", with: ".", options: .caseInsensitive)
        guard !dots.contains("..") else { return nil }
        let clean = pathname.replacingOccurrences(of: #"(?<=/)(?:\.|%2[eE])(?:/|$)"#, with: "", options: .regularExpression)
            + path.dropFirst(pathname.count)
        guard isAppPath(clean), let url = URL(string: clean, relativeTo: base)?.absoluteURL,
              let resolved = URLComponents(url: url, resolvingAgainstBaseURL: true),
              resolved.scheme == base.scheme, resolved.host == base.host, resolved.port == nil,
              resolved.user == nil, resolved.password == nil else { return nil }
        return resolved
    }
}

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
        AppLinkRouter.shared.attach(webView: webView)
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        VeloTraceBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

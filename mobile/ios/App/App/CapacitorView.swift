import SwiftUI
import Capacitor
import WebKit

/// Deliver the latest app link after Vue mounts and the initial navigation completes.
@MainActor
final class AppLinkRouter {
    static let shared = AppLinkRouter()
    private static let base = URL(string: "http://127.0.0.1")!
    private weak var webView: WKWebView?
    private var loadingObservation: NSKeyValueObservation?
    private var pendingPath: String?
    private var linkGeneration = 0

    private static let deliveryScript = """
        window.__veloTraceCancelLink?.();
        return new Promise(resolve => {
            const observer = new MutationObserver(navigate);
            function disconnect() {
                observer.disconnect();
                document.removeEventListener('DOMContentLoaded', navigate);
                window.removeEventListener('load', navigate);
            }
            function cancel() {
                disconnect();
                resolve('failed');
            }
            async function navigate() {
                const router = document.getElementById('app')?.__vue_app__?.config?.globalProperties?.$router;
                if (!router) return;
                disconnect();
                try {
                    await router.isReady();
                    if (window.__veloTraceCancelLink !== cancel) return;
                    // A resolved navigation includes a leave guard declining the link.
                    await router.push(targetPath);
                    resolve('delivered');
                } catch {
                    resolve('failed');
                } finally {
                    if (window.__veloTraceCancelLink === cancel) delete window.__veloTraceCancelLink;
                }
            }
            window.__veloTraceCancelLink = cancel;
            observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
            document.addEventListener('DOMContentLoaded', navigate);
            window.addEventListener('load', navigate);
            navigate();
        });
        """

    func attach(webView: WKWebView?) {
        loadingObservation?.invalidate()
        linkGeneration += 1
        self.webView = webView
        loadingObservation = webView?.observe(\.isLoading, options: [.initial, .new]) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.deliverPendingLink() }
        }
    }

    func enqueue(url: URL) {
        guard let path = Self.appLinkPath(url) else { return }
        pendingPath = path
        deliverPendingLink()
    }

    private func deliverPendingLink() {
        // A new document invalidates a previous acknowledgement even when the path is unchanged.
        linkGeneration += 1
        guard let path = pendingPath, let webView, !webView.isLoading else { return }
        let generation = linkGeneration
        Task { [weak self, weak webView] in
            guard let webView, self?.linkGeneration == generation else { return }
            do {
                let result = try await webView.callAsyncJavaScript(
                    Self.deliveryScript, arguments: ["targetPath": path], in: nil, contentWorld: .page
                )
                guard let self, self.linkGeneration == generation else { return }
                if result as? String == "delivered" {
                    self.pendingPath = nil
                } else {
                    NSLog("App link navigation failed")
                }
            } catch {
                guard self?.linkGeneration == generation else { return }
                NSLog("App link delivery failed: %@", error.localizedDescription)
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

import SwiftUI
import WebKit

#if os(iOS)
import UIKit
typealias DeskRepresentable = UIViewRepresentable
#else
typealias DeskRepresentable = NSViewRepresentable
#endif

struct DeskWebView: DeskRepresentable {
    let log: PaperLog
    @Binding var failed: Bool
    @Environment(\.openURL) private var openURL

    func makeCoordinator() -> Coordinator {
        Coordinator(log: log, openURL: openURL, failed: $failed)
    }

    private func makeDesk(_ context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let handler = context.coordinator
        for name in ["homebaseData", "homebaseReceipt", "homebaseHistory"] {
            config.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: name)
        }
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = handler
        #if os(iOS)
        view.isOpaque = false
        view.backgroundColor = UIColor(named: "LaunchBackground")
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .onDrag
        #endif
        if let file = handler.document {
            view.loadFileURL(file, allowingReadAccessTo: file)
        } else {
            DispatchQueue.main.async { failed = true }
        }
        return view
    }

    #if os(iOS)
    func makeUIView(context: Context) -> WKWebView { makeDesk(context) }
    func updateUIView(_ view: WKWebView, context: Context) {}
    #else
    func makeNSView(context: Context) -> WKWebView { makeDesk(context) }
    func updateNSView(_ view: WKWebView, context: Context) {}
    #endif

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
        let document = Bundle.main.url(forResource: "desk", withExtension: "html")?.standardizedFileURL
        private let log: PaperLog
        private let transport = MarketTransport()
        private let openURL: OpenURLAction
        private var failed: Binding<Bool>

        init(log: PaperLog, openURL: OpenURLAction, failed: Binding<Bool>) {
            self.log = log
            self.openURL = openURL
            self.failed = failed
        }

        private func bundled(_ url: URL?) -> Bool {
            guard let url, let document, url.isFileURL else { return false }
            return url.standardizedFileURL == document
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            let url = action.request.url
            if action.targetFrame?.isMainFrame == true, bundled(url) {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            guard action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
                  bundled(webView.url), let url, url.scheme == "https",
                  url.host == "etherscan.io" || url.host == "www.exchangerate-api.com"
            else { return }
            openURL(url)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            failed.wrappedValue = true
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { failed.wrappedValue = true }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { failed.wrappedValue = true }
        }

        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage,
                                   replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
            guard message.frameInfo.isMainFrame, bundled(message.webView?.url),
                  let data = message.body as? [String: Any]
            else { return replyHandler(nil, "Unknown source.") }
            switch message.name {
            case "homebaseHistory":
                log.reviewing = true
                replyHandler(true, nil)
            case "homebaseReceipt":
                guard let trade = PaperTrade(data) else { return replyHandler(nil, "Invalid receipt.") }
                log.save(trade)
                replyHandler(true, nil)
            case "homebaseData":
                guard let url = data["url"] as? String, let method = data["method"] as? String,
                      let body = data["body"] as? String
                else { return replyHandler(nil, "Invalid market request.") }
                Task {
                    do {
                        let result = try await transport.load(url: url, method: method, body: body)
                        replyHandler(["status": result.status, "body": result.body], nil)
                    } catch {
                        replyHandler(nil, "Public market data unavailable.")
                    }
                }
            default:
                replyHandler(nil, "Unsupported action.")
            }
        }
    }
}

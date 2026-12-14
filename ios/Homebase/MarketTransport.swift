import Foundation

/// only the dashboard's read-only market feeds can leave the bundled page.
struct MarketTransport: Sendable {
    enum Failure: Error {
        case unsupportedRequest, invalidResponse
    }

    private static let maximumResponse = 1_048_576
    private static let rpcEndpoints = ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"]
    private static let publicFeeds: Set<String> = [
        "https://forex-api.coin.z.com/public/v1/ticker",
        "https://open.er-api.com/v6/latest/GBP",
        "https://api.exchange.coinbase.com/products/ETH-GBP/ticker",
        "https://api.kraken.com/0/public/Trades?pair=ETHGBP&count=1"
    ]

    private static func allowsFeed(_ url: String) -> Bool {
        publicFeeds.contains(url)
            || url.wholeMatch(of: #/https://api\.frankfurter\.dev/v2/rates\?base=GBP&quotes=USD,EUR,JPY,CHF,IDR,KWD&from=[0-9]{4}-[0-9]{2}-[0-9]{2}/#) != nil
            || url.wholeMatch(of: #/https://forex-api\.coin\.z\.com/public/v1/klines\?symbol=(GBP_USD|GBP_JPY|EUR_GBP|CHF_JPY)&interval=1min&date=[0-9]{8}&priceType=(ASK|BID)/#) != nil
    }

    private static func allowsCall(_ params: [Any]) -> Bool {
        guard params.count == 2,
              let target = params[0] as? [String: String], target.count == 2,
              let address = target["to"], address.wholeMatch(of: #/0x[0-9a-f]{40}/#) != nil,
              let data = target["data"],
              let block = params[1] as? String, block.wholeMatch(of: #/0x[0-9a-f]{1,64}/#) != nil
        else { return false }

        // the factory and quoter take fixed-length arguments. discovered pools only need getters.
        if address == "0x1f98431c8ad98523631ae4a59f267346ea31f984" {
            return data.wholeMatch(of: #/0x1698ee82[0-9a-f]{192}/#) != nil
        }
        if address == "0x61ffe014ba17989e743c5f6cb21bf9697530b21e" {
            return data == "0xc45a0155" || data.wholeMatch(of: #/0xc6a5026a[0-9a-f]{320}/#) != nil
        }
        return ["0x313ce567", "0xc45a0155", "0x0dfe1681", "0xd21220a7", "0xddca3f43",
                "0x3850c7bd", "0x1a686502"].contains(data)
    }

    private static func allowsJob(_ job: [String: Any], id: Int) -> Bool {
        guard job.count == 4, job["jsonrpc"] as? String == "2.0",
              let number = job["id"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number as? Int == id, let params = job["params"] as? [Any]
        else { return false }
        switch job["method"] as? String {
        case "eth_chainId", "eth_maxPriorityFeePerGas": return params.isEmpty
        case "eth_getBlockByNumber":
            guard params.count == 2, let tag = params[0] as? String,
                  let full = params[1] as? NSNumber, CFGetTypeID(full) == CFBooleanGetTypeID(),
                  !full.boolValue else { return false }
            return tag == "latest" || tag.wholeMatch(of: #/0x[0-9a-f]{1,64}/#) != nil
        case "eth_call": return allowsCall(params)
        default: return false
        }
    }

    func request(url: String, method: String, body: String?) throws -> URLRequest {
        guard url.utf8.count <= 256, let destination = URL(string: url) else { throw Failure.unsupportedRequest }
        var request = URLRequest(url: destination)
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        switch method {
        case "GET" where body?.isEmpty != false && Self.allowsFeed(url):
            break
        case "POST" where Self.rpcEndpoints.contains(url):
            guard let body, body.utf8.count <= 16_384,
                  let jobs = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [[String: Any]],
                  (1...20).contains(jobs.count),
                  jobs.enumerated().allSatisfy({ Self.allowsJob($0.element, id: $0.offset) })
            else { throw Failure.unsupportedRequest }
            // transmit only the parsed, checked values so duplicate keys cannot change the request.
            request.httpBody = try JSONSerialization.data(withJSONObject: jobs)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        default: throw Failure.unsupportedRequest
        }
        request.httpMethod = method
        return request
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        #if os(macOS)
        // command-line checks on managed macs use the same forward proxy as npm.
        let env = ProcessInfo.processInfo.environment
        if let raw = env["HTTPS_PROXY"] ?? env["https_proxy"], let proxy = URL(string: raw),
           proxy.scheme == "http", let host = proxy.host, let port = proxy.port,
           proxy.user == nil && proxy.password == nil {
            configuration.connectionProxyDictionary = [
                "HTTPSEnable": true, "HTTPSProxy": host, "HTTPSPort": port
            ]
        }
        #endif
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.timeoutIntervalForResource = 10
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    func load(url: String, method: String, body: String?) async throws -> (status: Int, body: String) {
        let outbound = try request(url: url, method: method, body: body)
        let (bytes, response) = try await Self.session.bytes(for: outbound)
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse, http.expectedContentLength <= Self.maximumResponse
        else { throw Failure.invalidResponse }
        guard (200...299).contains(http.statusCode) else { return (http.statusCode, "") }
        var data = Data()
        for try await byte in bytes {
            guard data.count < Self.maximumResponse else { throw Failure.invalidResponse }
            data.append(byte)
        }
        guard let text = String(data: data, encoding: .utf8) else { throw Failure.invalidResponse }
        return (http.statusCode, text)
    }
}

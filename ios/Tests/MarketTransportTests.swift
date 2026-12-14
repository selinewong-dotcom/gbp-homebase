import Foundation

@main
struct MarketTransportTests {
    static let transport = MarketTransport()
    static let ticker = "https://forex-api.coin.z.com/public/v1/ticker"
    static let candles = "https://forex-api.coin.z.com/public/v1/klines?symbol=GBP_USD&interval=1min&date=20261214&priceType=ASK"
    static let archive = "https://api.frankfurter.dev/v2/rates?base=GBP&quotes=USD,EUR,JPY,CHF,IDR,KWD&from=2026-11-09"
    static let rpc = "https://ethereum-rpc.publicnode.com"
    static let fallback = "https://eth.drpc.org"
    static let chain = #"{"jsonrpc":"2.0","id":0,"method":"eth_chainId","params":[]}"#
    static let head = #"{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["latest",false]}"#
    static let tip = #"{"jsonrpc":"2.0","id":2,"method":"eth_maxPriorityFeePerGas","params":[]}"#
    static let factory = "0x1f98431c8ad98523631ae4a59f267346ea31f984"
    static let quoter = "0x61ffe014ba17989e743c5f6cb21bf9697530b21e"
    static let pool = "0x27f6c8289550fce67f6b50bed1f519966afe5287"

    static func call(_ to: String, _ data: String) -> String {
        #"[{"jsonrpc":"2.0","id":0,"method":"eth_call","params":[{"to":"\#(to)","data":"\#(data)"},"0x123"]}]"#
    }

    static func check(_ url: String, _ method: String = "GET", _ body: String? = nil, allowed: Bool) {
        let result = try? transport.request(url: url, method: method, body: body)
        precondition((result != nil) == allowed, "Incorrect permission for \(method) \(url) \(body?.prefix(45) ?? "")")
        if let result {
            precondition(!result.httpShouldHandleCookies)
            precondition(result.httpMethod == method)
            precondition((result.httpBody != nil) == (method == "POST"))
            precondition(result.value(forHTTPHeaderField: "Authorization") == nil)
        }
    }

    static func main() async {
        for url in [ticker, candles, archive, "https://open.er-api.com/v6/latest/GBP",
                    "https://api.exchange.coinbase.com/products/ETH-GBP/ticker",
                    "https://api.kraken.com/0/public/Trades?pair=ETHGBP&count=1"] {
            check(url, allowed: true)
            check(url, "GET", "", allowed: true)
            check(url, "POST", "[]", allowed: false)
        }
        for url in [ticker + "?redirect=other", ticker + "#fragment", ticker + "/..", archive + "&from=0",
                    "https://open.er-api.com@invalid.example/v6/latest/GBP",
                    "http://forex-api.coin.z.com/public/v1/ticker", "file:///index.html",
                    candles.replacingOccurrences(of: "GBP_USD", with: "OTHER"),
                    candles.replacingOccurrences(of: "20261214", with: "latest")] {
            check(url, allowed: false)
        }
        check(ticker, "GET", "unexpected", allowed: false)
        check(rpc, allowed: false)
        check(rpc + "?key=secret", "POST", "[\(chain)]", allowed: false)
        check(rpc, "POST", "[\(chain),\(head),\(tip)]", allowed: true)
        check(fallback, "POST", "[\(chain)]", allowed: true)

        let factoryCall = "0x1698ee82" + String(repeating: "0", count: 192)
        let quoteCall = "0xc6a5026a" + String(repeating: "0", count: 320)
        check(rpc, "POST", call(factory, factoryCall), allowed: true)
        check(rpc, "POST", call(quoter, quoteCall), allowed: true)
        check(rpc, "POST", call(pool, "0x3850c7bd"), allowed: true)
        check(rpc, "POST", call(quoter, quoteCall + "00"), allowed: false)
        check(rpc, "POST", call(pool, quoteCall), allowed: false)
        check(rpc, "POST", call(pool, "0xa9059cbb"), allowed: false)
        let write = head.replacingOccurrences(of: "eth_getBlockByNumber", with: "eth_sendRawTransaction")
        let jobs = (0..<21).map { chain.replacingOccurrences(of: #""id":0"#, with: "\"id\":\($0)") }
        check(rpc, "POST", "[" + jobs.prefix(20).joined(separator: ",") + "]", allowed: true)
        for body in ["[]", chain, "[\(chain),\(write)]", "[\(chain),\(chain)]",
                     "[" + jobs.joined(separator: ",") + "]", String(repeating: " ", count: 16_385),
                     "[\(chain),\(head.replacingOccurrences(of: "false", with: "true"))]"] {
            check(rpc, "POST", body, allowed: false)
        }
        print("market transport validation passed")

        if CommandLine.arguments.contains("--smoke") {
            do {
                let fx = try await transport.load(url: ticker, method: "GET", body: nil)
                let body = try JSONSerialization.jsonObject(with: Data(fx.body.utf8)) as? [String: Any]
                guard fx.status == 200, (body?["data"] as? [Any])?.isEmpty == false
                else { throw MarketTransport.Failure.invalidResponse }
                print("public fx ticker smoke passed")
                let eth = try await transport.load(url: rpc, method: "POST", body: "[\(chain)]")
                let records = try JSONSerialization.jsonObject(with: Data(eth.body.utf8)) as? [[String: Any]]
                guard eth.status == 200, records?.first?["result"] as? String == "0x1"
                else { throw MarketTransport.Failure.invalidResponse }
                print("ethereum mainnet read-only smoke passed")
            } catch {
                print("market feed smoke failed: \(error.localizedDescription)")
                exit(1)
            }
        }
    }
}

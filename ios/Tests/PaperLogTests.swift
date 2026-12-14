import Foundation

@main
struct PaperLogTests {
    @MainActor static func main() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let demo: [String: Any] = [
            "route": ["GBPe","USDC","EURC","GBPe"], "input": 1000.0, "out": 1004.050873,
            "net": 3.893182, "gas": 0.157691, "source": "demo", "block": ""
        ]
        let book = PaperLog(directory: dir)
        let receipt = PaperTrade(demo)!
        book.save(receipt)
        precondition(book.problem == nil)
        precondition(PaperLog(directory: dir).trades == [receipt])
        var quote = demo
        quote["source"] = "public"
        precondition(PaperTrade(quote) == nil)
        quote["route"] = ["tGBP","USDC","tGBP"]
        quote["block"] = "26628771"
        quote["out"] = 999.0
        quote["net"] = -1.157691
        let estimate = PaperTrade(quote)!
        book.save(estimate)
        precondition(PaperLog(directory: dir).trades == [estimate, receipt])
        for (key, bad) in [("input", -4 as Any), ("source", "live"), ("gas", true),
                           ("net", Double.infinity), ("out", 1001), ("route", ["GBPe","GBPe"])] {
            var malformed = demo
            malformed[key] = bad
            precondition(PaperTrade(malformed) == nil)
        }
        for _ in 0...PaperLog.limit { book.save(PaperTrade(demo)!) }
        precondition(PaperLog(directory: dir).trades.count == PaperLog.limit)
        book.clear()
        precondition(PaperLog(directory: dir).trades.isEmpty)
        print("paper log tests passed")
    }
}

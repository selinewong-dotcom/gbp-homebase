import Combine
import Foundation

struct PaperTrade: Codable, Identifiable, Equatable {
    let id: UUID
    let recorded: Date
    let source: String
    let route: [String]
    let input: Double
    let out: Double
    let gas: Double
    let net: Double
    let block: String

    var isDemo: Bool { source == "demo" }
    var label: String { isDemo ? "Demo" : "Public estimate" }
    var path: String { route.joined(separator: " → ") }

    // validate the web view's message before preserving a receipt on the device.
    init?(_ dictionary: [String: Any], recorded: Date = Date()) {
        func number(_ key: String) -> Double? {
            guard let value = dictionary[key] as? NSNumber,
                  CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite
            else { return nil }
            return value.doubleValue
        }
        guard let source = dictionary["source"] as? String,
              let block = dictionary["block"] as? String,
              let route = dictionary["route"] as? [String],
              let input = number("input"), let out = number("out"),
              let gas = number("gas"), let net = number("net")
        else { return nil }
        self.id = UUID()
        self.recorded = recorded
        self.source = source
        self.block = block
        self.route = route
        self.input = input
        self.out = out
        self.gas = gas
        self.net = net
        guard valid else { return nil }
    }

    var valid: Bool {
        guard (3...5).contains(route.count),
              let first = route.first, first == route.last,
              ["GBPe", "VGBP", "tGBP"].contains(first),
              Set(route.dropLast()).count == route.count - 1,
              route.allSatisfy({ $0.range(of: "^[A-Za-z0-9]{1,12}$", options: .regularExpression) != nil }),
              [input, out, net, gas].allSatisfy({ $0.isFinite }),
              (0.01...1_000_000).contains(input), out > 0, gas >= 0,
              abs(out - input - gas - net) <= max(0.000001, abs(out) * 1e-12)
        else { return false }
        return isDemo ? block.isEmpty :
            source == "public" && first == "tGBP" && (UInt64(block) ?? 0) > 0
    }
}

@MainActor
final class PaperLog: ObservableObject {
    @Published private(set) var trades: [PaperTrade] = []
    @Published var reviewing = false
    @Published var problem: String?
    private let file: URL
    private var damaged = false
    static let limit = 200

    init(directory: URL = URL.applicationSupportDirectory) {
        file = directory.appendingPathComponent("PaperTrades-v1.json")
        guard FileManager.default.fileExists(atPath: file.path) else { return }
        do {
            let data = try Data(contentsOf: file)
            let items = try JSONDecoder().decode([PaperTrade].self, from: data)
            guard items.allSatisfy({ $0.valid }) else { throw CocoaError(.fileReadCorruptFile) }
            trades = Array(items.prefix(Self.limit))
        } catch {
            damaged = true
            problem = "Saved history could not be read. New receipts will stay in memory until you clear history."
        }
    }

    func save(_ trade: PaperTrade) {
        guard trade.valid else { return }
        trades = [trade] + trades.prefix(Self.limit - 1)
        guard !damaged else { return }
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(trades)
            try data.write(to: file, options: .atomic)
            var localFile = file
            var options = URLResourceValues()
            options.isExcludedFromBackup = true
            try localFile.setResourceValues(options)
            problem = nil
        } catch {
            problem = "Could not save history on this device. Recent receipts may disappear when you close the app."
        }
    }

    func clear() {
        do {
            if FileManager.default.fileExists(atPath: file.path) {
                try FileManager.default.removeItem(at: file)
            }
            trades = []
            damaged = false
            problem = nil
        } catch {
            problem = "History could not be cleared. Please try again."
        }
    }
}

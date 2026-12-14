import SwiftUI

@main
struct GBPHomebaseApp: App {
    @StateObject private var log = PaperLog()

    var body: some Scene {
        WindowGroup {
            DashboardView(log: log)
                .preferredColorScheme(.dark)
                .tint(Color(red: 0.33, green: 0.72, blue: 1))
        }
    }
}

struct DashboardView: View {
    @ObservedObject var log: PaperLog
    @State private var failed = false
    @State private var reload = UUID()

    var body: some View {
        ZStack {
            Color("LaunchBackground").ignoresSafeArea()
            if failed {
                ContentUnavailableView {
                    Label("Couldn’t open the desk", systemImage: "chart.line.uptrend.xyaxis")
                } description: {
                    Text("Try reloading the dashboard. Saved paper history will stay on this device.")
                } actions: {
                    Button("Reload dashboard") {
                        reload = UUID()
                        failed = false
                    }
                    Button("Paper history") { log.reviewing = true }
                }
            } else {
                DeskWebView(log: log, failed: $failed).id(reload)
            }
        }
        .sheet(isPresented: $log.reviewing) {
            PaperJournal(log: log)
        }
    }
}

private struct PaperJournal: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var log: PaperLog
    @State private var confirming = false
    @State private var filter = "all"
    private var shown: [PaperTrade] {
        log.trades.filter { filter == "all" || $0.source == filter }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker("Data source", selection: $filter) {
                        Text("All").tag("all")
                        Text("Public").tag("public")
                        Text("Demo").tag("demo")
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                    if let warning = log.problem {
                        Label(warning, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                    }
                } footer: {
                    Text("Up to 200 paper trades are saved on this device. Net estimates include gas. No funds moved.")
                }
                if shown.isEmpty {
                    ContentUnavailableView(
                        "No paper trades yet", systemImage: "clock.arrow.circlepath",
                        description: Text("Simulate a hop on the dashboard to save a receipt.")
                    )
                    .listRowBackground(Color.clear)
                } else {
                    Section("Most recent first") {
                        ForEach(shown) { trade in
                            TradeRow(trade: trade)
                        }
                    }
                }
            }
            .navigationTitle("Paper history")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if !log.trades.isEmpty || log.problem != nil {
                        Button("Clear", role: .destructive) { confirming = true }
                            .foregroundStyle(.red)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .confirmationDialog("Clear all saved paper trades?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Clear all history", role: .destructive) {
                    log.clear()
                    filter = "all"
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This removes public and demo receipts from this device. The current session’s blotter stays open.")
            }
        }
    }
}

private struct TradeRow: View {
    let trade: PaperTrade

    private func gbp(_ amount: Double) -> String {
        amount.formatted(.currency(code: "GBP").locale(Locale(identifier: "en_GB")).precision(.fractionLength(2...6)))
    }

    private var net: String { (trade.net > 0 ? "+" : "") + gbp(trade.net) }
    private var summary: String {
        [trade.label, trade.path, trade.recorded.formatted(), "Input " + gbp(trade.input),
         "Output " + gbp(trade.out), "Gas " + gbp(trade.gas), "Estimated net " + net,
         trade.isDemo ? "Simulation only" : "Ethereum block " + trade.block].joined(separator: "\n")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text(trade.label).foregroundStyle(.secondary)
                Spacer()
                Text(trade.recorded, format: .dateTime.day().month().hour().minute().second())
                    .foregroundStyle(.secondary)
            }.font(.caption)
            Text(trade.path).font(.headline).fixedSize(horizontal: false, vertical: true)
            LabeledContent("Trade size", value: gbp(trade.input))
            LabeledContent("Output", value: gbp(trade.out))
            LabeledContent("Estimated gas", value: gbp(trade.gas))
            LabeledContent("Estimated net") {
                Text(net)
                    .fontWeight(.semibold)
                    .foregroundStyle(trade.net > 0 ? Color.mint : trade.net < 0 ? Color.red : Color.secondary)
            }
            HStack {
                if !trade.isDemo, let url = URL(string: "https://etherscan.io/block/" + trade.block) {
                    Link("Block " + trade.block, destination: url)
                }
                Spacer()
                ShareLink(item: summary) {
                    Label("Share receipt", systemImage: "square.and.arrow.up")
                }
            }.font(.footnote).buttonStyle(.borderless)
        }.font(.subheadline).monospacedDigit().padding(.vertical, 5)
    }
}

use crate::graph::*;
use ruint::aliases::U256;
pub const HOMES: [&str; 3] = ["GBPe", "tGBP", "VGBP"];
// Liquidity targets in GBP per side. Bias is in basis points.
const SPEC: [(u16, u16, &str, u16, i64, u64); 16] = [
    (0, 1, "Uniswap", 5, 6, 4500000),
    (1, 2, "Curve", 1, 22, 6500000),
    (2, 0, "SushiSwap", 5, 23, 3800000),
    (0, 3, "Uniswap", 5, 9, 5200000),
    (3, 1, "SushiSwap", 5, 4, 4400000),
    (0, 4, "Curve", 1, 9, 5400000),
    (4, 5, "Uniswap", 1, 13, 5200000),
    (5, 0, "Balancer", 5, 18, 3000000),
    (1, 0, "Balancer", 5, 18, 3200000),
    (0, 6, "SushiSwap", 30, 27, 7600000),
    (6, 4, "Uniswap", 5, 26, 3000000),
    (0, 7, "Curve", 5, 7, 4000000),
    (7, 8, "Balancer", 1, 13, 4700000),
    (8, 4, "Curve", 1, 9, 5800000),
    (4, 0, "Uniswap", 5, 3, 1800000),
    (5, 3, "SushiSwap", 100, -1, 2000000),
];
const TOKENS: [(&str, u8, u64, u64); 9] = [
    ("GBP", 6, 1, 1),
    ("USDC", 6, 12846, 10000),
    ("EURC", 6, 11734, 10000),
    ("WETH", 18, 1, 2512),
    ("USDT", 6, 12845, 10000),
    ("DAI", 18, 12844, 10000),
    ("WBTC", 8, 1, 74560),
    ("FRAX", 18, 12849, 10000),
    ("USDS", 18, 12845, 10000),
];
fn reserve(token: u16, depth: u64, skew: i64) -> U256 {
    let (_, d, num, den) = TOKENS[token as usize];
    U256::from(depth) * U256::from(num) * scale(d) * U256::from(2_000_000 + skew)
        / U256::from(2_000_000 * den)
}
fn targets(i: usize, t: u64) -> (U256, U256) {
    let (a, b, _, _, bias, depth) = SPEC[i];
    // Periodic deterministic motion only controls target liquidity, never fills.
    let phase = t as f64 / (296. + 24. * i as f64);
    let skew = (100.
        * (bias as f64 * phase.cos()
            + 3. * (phase * 2.1 + i as f64).sin()
            + 0.9 * (t as f64 / 64. + i as f64).sin()))
    .round() as i64;
    (reserve(a, depth, -skew), reserve(b, depth, skew))
}
pub struct Paper {
    pub book: Book,
    tick: u64,
}
impl Paper {
    pub fn new(home: &str, at: u64) -> Self {
        assert!(HOMES.contains(&home));
        let tokens = TOKENS
            .iter()
            .enumerate()
            .map(|(i, &(s, decimals, ..))| Token {
                symbol: if i == 0 { home } else { s }.into(),
                decimals,
            })
            .collect();
        let pools = SPEC
            .iter()
            .enumerate()
            .map(|(i, &(a, b, venue, fee_bps, ..))| {
                let (x, y) = targets(i, 0);
                Pool {
                    address: format!("paper-{i}"),
                    a,
                    b,
                    fee_bps,
                    venue,
                    model: Model::Xyk { x, y },
                }
            })
            .collect();
        Self {
            book: Book::new(
                tokens,
                pools,
                0,
                Gas {
                    base_wei: 115000000,
                    tip_wei: 20000000,
                    native_gbp_micro: 2512000000,
                },
                at,
                None,
            )
            .unwrap(),
            tick: 0,
        }
    }
    pub fn advance(&mut self, at: u64) {
        let b = &mut self.book;
        self.tick += 1;
        for (i, p) in b.pools.iter_mut().enumerate() {
            let (ox, oy) = targets(i, self.tick - 1);
            let (nx, ny) = targets(i, self.tick);
            let evolve = |v: U256, old: U256, new: U256| {
                let drift = v.abs_diff(old) * U256::from(9935) / U256::from(10000);
                if v > old {
                    new + drift
                } else {
                    new.saturating_sub(drift).max(U256::ONE)
                }
            };
            if let Model::Xyk { x, y } = &mut p.model {
                *x = evolve(*x, ox, nx);
                *y = evolve(*y, oy, ny)
            }
        }
        b.gas.base_wei = (115_000_000. + 12_000_000. * (self.tick as f64 / 136.).sin()) as u128;
        b.at = at;
    }
    pub fn fill(
        &mut self,
        id: usize,
        input: U256,
        quoted: U256,
        bps: u16,
        at: u64,
        now: u64,
    ) -> Result<Evaluation, &'static str> {
        let b = &mut self.book;
        if !(1..=500).contains(&bps)
            || at > now + 1000
            || now.abs_diff(at) > 5000
            || now.abs_diff(b.at) > 5000
            || quoted.is_zero()
        {
            return Err("Invalid limit or stale quote");
        }
        let route = b.routes.get(id).ok_or("Unknown route")?;
        let cost = b.gas.cost(route.len, b.decimals()).ok_or("Invalid gas")?;
        let q = b.price(id, input, cost).ok_or("No liquidity")?;
        let min = quoted
            .checked_mul(U256::from(10000 - bps))
            .ok_or("Invalid quote")?
            .div_ceil(U256::from(10000));
        if q.amounts[route.len] < min {
            return Err("Price moved past your limit");
        }
        // Stage all changes before committing. Routes contain no repeated pools.
        let mut updates = [(U256::ZERO, U256::ZERO); 4];
        for (i, e) in route.steps().iter().enumerate() {
            let p = &b.pools[e.pool as usize];
            let Model::Xyk { x, y } = p.model else {
                return Err("Unknown simulator");
            };
            let (dx, dy) = (q.amounts[i], q.amounts[i + 1]);
            updates[i] = if p.a == e.from {
                (x.checked_add(dx).ok_or("Size")?, y - dy)
            } else {
                (x - dy, y.checked_add(dx).ok_or("Size")?)
            };
        }
        for (e, (x, y)) in route.steps().iter().zip(updates) {
            b.pools[e.pool as usize].model = Model::Xyk { x, y }
        }
        Ok(q)
    }
}

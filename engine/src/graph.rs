use crate::cl;
use ruint::{Uint, aliases::U256};
use std::cmp::Reverse;

pub type TokenId = u16;
pub struct Token {
    pub symbol: String,
    pub decimals: u8,
}
pub struct Pool {
    pub address: String,
    pub venue: &'static str,
    pub a: TokenId,
    pub b: TokenId,
    pub fee_bps: u16,
    pub model: Model,
}
pub enum Model {
    Xyk {
        x: U256,
        y: U256,
    },
    V3 {
        state: cl::State,
        ticks: Vec<cl::Tick>,
    },
}
#[derive(Copy, Clone, Default, Debug)]
pub struct Edge {
    pub pool: u16,
    pub from: TokenId,
    pub to: TokenId,
}
#[derive(Copy, Clone, Default, Debug)]
pub struct Route {
    pub edges: [Edge; 4],
    pub len: usize,
}
impl Route {
    pub fn steps(&self) -> &[Edge] {
        &self.edges[..self.len]
    }
}
pub struct Book {
    pub tokens: Vec<Token>,
    pub pools: Vec<Pool>,
    pub adj: Vec<Vec<Edge>>,
    pub routes: Vec<Route>,
    pub home: TokenId,
    pub gas: Gas,
    pub at: u64,
    pub block: Option<u64>,
}
#[derive(Debug, Clone, Copy)]
pub struct Gas {
    pub base_wei: u128,
    pub tip_wei: u128,
    pub native_gbp_micro: u128,
}
pub fn scale(d: u8) -> U256 {
    U256::from(10u128.pow(d as u32))
}
impl Gas {
    pub fn cost(self, hops: usize, decimals: u8) -> Option<U256> {
        let wei = U256::from(self.base_wei.checked_add(self.tip_wei)?);
        let cost = wei
            .checked_mul(U256::from(180000 + 95000 * hops))?
            .checked_mul(U256::from(self.native_gbp_micro))?
            .checked_mul(scale(decimals))?;
        Some(cost.div_ceil(scale(24)))
    }
}
/// The usual V2-sized reserve path uses U256 only. Widen before a product
/// would overflow, retaining the single floor at the end of the swap.
pub fn swap(dx: U256, x: U256, y: U256, fee_ppm: u32) -> Option<U256> {
    if x.is_zero() || y.is_zero() || fee_ppm >= 1_000_000 {
        return None;
    }
    let m = U256::from(1_000_000);
    let f = U256::from(1_000_000 - fee_ppm);
    if let Some(p) = dx.checked_mul(f)
        && let Some(num) = y.checked_mul(p)
        && let Some(den) = x.checked_mul(m).and_then(|v| v.checked_add(p))
    {
        return Some(num / den);
    }
    type Wide = Uint<768, 12>;
    let paid = Wide::from(dx) * Wide::from(f);
    Some(U256::from(
        Wide::from(y) * paid / (Wide::from(x) * Wide::from(m) + paid),
    ))
}
impl Pool {
    pub fn output(&self, forward: bool, dx: U256) -> Option<U256> {
        let ppm = u32::from(self.fee_bps) * 100;
        let out = match &self.model {
            Model::Xyk { x, y } => {
                if forward {
                    swap(dx, *x, *y, ppm)
                } else {
                    swap(dx, *y, *x, ppm)
                }?
            }
            Model::V3 { state, ticks } => cl::get_amount_out(*state, ticks, forward, dx, ppm)?.0,
        };
        (!out.is_zero()).then_some(out)
    }
    // The marginal rate is solely for displaying price impact and peg deviation.
    pub fn spot(&self, forward: bool) -> f64 {
        let ratio = match &self.model {
            Model::Xyk { x, y } => f64::from(*y) / f64::from(*x),
            Model::V3 { state, .. } => (f64::from(state.sqrt_price_x96) / 2f64.powi(96)).powi(2),
        };
        if forward { ratio } else { 1. / ratio }
    }
}
#[derive(Copy, Clone, Debug, Default)]
pub struct Evaluation {
    pub route: usize,
    pub amounts: [U256; 5],
    pub gas: U256,
    // Sign-magnitude key, ordered exactly even for negative returns.
    pub key: (bool, U256),
}
impl Evaluation {
    pub fn profitable(self, at: u64, now: u64) -> bool {
        self.key.0 && now.abs_diff(at) <= 5000 && at <= now.saturating_add(1000)
    }
}
pub fn net_key(out: U256, cost: U256) -> (bool, U256) {
    if out > cost {
        (true, out - cost)
    } else {
        (false, U256::MAX - (cost - out))
    }
}
impl Book {
    pub fn new(
        tokens: Vec<Token>,
        pools: Vec<Pool>,
        home: TokenId,
        gas: Gas,
        at: u64,
        block: Option<u64>,
    ) -> Result<Self, String> {
        if tokens.len() > u16::MAX as usize
            || pools.len() > u16::MAX as usize
            || home as usize >= tokens.len()
            || tokens.iter().any(|t| !(2..=18).contains(&t.decimals))
        {
            return Err("invalid tokens".into());
        }
        let mut adj = vec![Vec::new(); tokens.len()];
        for (i, p) in pools.iter().enumerate() {
            if p.a == p.b
                || !matches!(p.fee_bps, 1 | 5 | 30 | 100)
                || pools[..i]
                    .iter()
                    .any(|q| p.address.eq_ignore_ascii_case(&q.address))
            {
                return Err("duplicate or invalid pool".into());
            }
            for (from, to) in [(p.a, p.b), (p.b, p.a)] {
                adj.get_mut(from as usize)
                    .ok_or("unknown token")?
                    .push(Edge {
                        pool: i as u16,
                        from,
                        to,
                    })
            }
        }
        let mut b = Self {
            tokens,
            pools,
            adj,
            routes: Vec::new(),
            home,
            gas,
            at,
            block,
        };
        b.walk(home, Route::default())?;
        if b.routes.is_empty() {
            return Err("no simple cycles".into());
        }
        Ok(b)
    }
    fn walk(&mut self, t: TokenId, r: Route) -> Result<(), String> {
        for i in 0..self.adj[t as usize].len() {
            let e = self.adj[t as usize][i];
            if r.steps()
                .iter()
                .any(|p| p.pool == e.pool || (e.to != self.home && p.from == e.to))
            {
                continue;
            }
            let mut next = r;
            next.edges[next.len] = e;
            next.len += 1;
            if e.to == self.home && next.len >= 2 {
                if self.routes.len() >= 50000 {
                    return Err("reduce configured pool universe".into());
                }
                self.routes.push(next)
            } else if next.len < 4 {
                self.walk(e.to, next)?
            }
        }
        Ok(())
    }
    pub fn decimals(&self) -> u8 {
        self.tokens[self.home as usize].decimals
    }
    pub fn price(&self, id: usize, input: U256, gas: U256) -> Option<Evaluation> {
        let r = self.routes.get(id)?;
        let mut amounts = [U256::ZERO; 5];
        amounts[0] = input;
        for (i, e) in r.steps().iter().enumerate() {
            let p = &self.pools[e.pool as usize];
            amounts[i + 1] = p.output(p.a == e.from, amounts[i])?;
        }
        Some(Evaluation {
            route: id,
            amounts,
            gas,
            key: net_key(amounts[r.len], input.checked_add(gas)?),
        })
    }
    /// Caller owns the workspace. No per-tick heap allocation or stable-sort scratch buffer.
    pub fn rank<'a>(&self, input: U256, scratch: &'a mut [Evaluation]) -> &'a [Evaluation] {
        assert!(scratch.len() >= self.routes.len());
        let costs = [2, 3, 4].map(|n| self.gas.cost(n, self.decimals()));
        let mut count = 0;
        for (i, r) in self.routes.iter().enumerate() {
            if let Some(q) = costs[r.len - 2].and_then(|g| self.price(i, input, g)) {
                scratch[count] = q;
                count += 1
            }
        }
        let rows = &mut scratch[..count];
        rows.sort_unstable_by_key(|q| (Reverse(q.key), q.route));
        rows
    }
}

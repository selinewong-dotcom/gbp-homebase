//! Exact-input V3 swaps in raw token units. All computations use stack integers.
//! Prices use Q64.96. Only the products and divisors that need it widen to 512 bits.

use ruint::aliases::{U256, U512};

const MAX_TICK: i32 = 887272;
const PPM: u32 = 1_000_000;
const Q96: U256 = U256::from_limbs([0, 1 << 32, 0, 0]);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Tick {
    pub index: i32,
    /// Change in active liquidity when the price crosses from left to right.
    pub net: i128,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct State {
    pub sqrt_price_x96: U256,
    pub liquidity: u128,
    /// The active tick from slot0. On a downward crossing this is the tick below the boundary.
    pub tick: i32,
}

// round(2^128 / sqrt(1.0001^(2^i))), generated with 200-digit decimal arithmetic.
const FACTORS: [u128; 20] = [
    0xfffcb933bd6fad37aa2d162d1a594001,
    0xfff97272373d413259a46990580e213a,
    0xfff2e50f5f656932ef12357cf3c7fdcc,
    0xffe5caca7e10e4e61c3624eaa0941cd0,
    0xffcb9843d60f6159c9db58835c926644,
    0xff973b41fa98c081472e6896dfb254c0,
    0xff2ea16466c96a3843ec78b326b52861,
    0xfe5dee046a99a2a811c461f1969c3053,
    0xfcbe86c7900a88aedcffc83b479aa3a4,
    0xf987a7253ac413176f2b074cf7815e54,
    0xf3392b0822b70005940c7a398e4b70f3,
    0xe7159475a2c29b7443b29c7fa6e889d9,
    0xd097f3bdfd2022b8845ad8f792aa5825,
    0xa9f746462d870fdf8a65dc1f90e061e5,
    0x70d869a156d2a1b890bb3df62baf32f7,
    0x31be135f97d08fd981231505542fcfa6,
    0x09aa508b5b7a84e1c677de54f3e99bc9,
    0x005d6af8dedb81196699c329225ee604,
    0x00002216e584f5fa1ea926041bedfe98,
    0x00000000048a170391f7dc42444e8fa2,
];

pub fn sqrt_at_tick(tick: i32) -> Option<U256> {
    let mut bits = tick.unsigned_abs();
    if bits > MAX_TICK as u32 {
        return None;
    }
    let mut ratio = U256::ONE << 128usize;
    while bits != 0 {
        let factor = FACTORS[bits.trailing_zeros() as usize];
        // Both operands are at most 2^128 and the factor is strictly smaller.
        ratio = (ratio * U256::from(factor)) >> 128usize;
        bits &= bits - 1;
    }
    if tick > 0 {
        ratio = U256::MAX / ratio;
    }
    Some(ratio.div_ceil(U256::ONE << 32usize))
}

/// Estimate log base sqrt(1.0001) using the leading bits of an integer binary
/// logarithm. Only comparisons with exact TickMath values decide the final tick.
fn tick_at_sqrt(price: U256) -> Option<i32> {
    let bit = price.bit_len().checked_sub(1)?;
    let mut significand = if bit >= 63 {
        price >> (bit - 63)
    } else {
        price << (63 - bit)
    }
    .to::<u128>();
    let mut log2 = (bit as i128 - 96) << 20;
    for k in (0..20).rev() {
        let square = significand * significand;
        let bit = square >> 127;
        log2 += (bit as i128) << k;
        significand = square >> (63 + bit as usize);
    }
    // round(2^32 * 2 / log2(1.0001))
    let mut tick = ((log2 * 59_543_866_431_248) >> 52) as i32;
    tick = tick.clamp(-MAX_TICK, MAX_TICK - 1);
    while sqrt_at_tick(tick)? > price {
        tick -= 1;
    }
    while sqrt_at_tick(tick + 1)? <= price {
        tick += 1;
    }
    Some(tick)
}

#[inline]
fn quotient(n: U512, d: U512, ceil: bool) -> Option<U256> {
    if d.is_zero() {
        return None;
    }
    let answer = if ceil { n.div_ceil(d) } else { n / d };
    U256::checked_from_limbs_slice(answer.as_limbs())
}

#[inline]
fn mul_div(a: U256, b: U256, d: U256, ceil: bool) -> Option<U256> {
    quotient(a.widening_mul(b), U512::from(d), ceil)
}

/// Amount of either token between two prices. Input rounds up, output rounds down.
fn delta(p: U256, q: U256, liquidity: u128, token0: bool, ceil: bool) -> Option<U256> {
    let diff = p.abs_diff(q);
    let l = U256::from(liquidity);
    if token0 {
        quotient((l << 96usize).widening_mul(diff), p.widening_mul(q), ceil)
    } else {
        mul_div(l, diff, Q96, ceil)
    }
}

fn next_price(p: U256, liquidity: u128, paid: U256, zero_for_one: bool) -> Option<U256> {
    let l = U256::from(liquidity);
    if l.is_zero() {
        return None;
    }
    if !zero_for_one {
        return p.checked_add(mul_div(paid, Q96, l, false)?);
    }
    let numerator = l << 96usize;
    match paid.checked_mul(p).and_then(|x| x.checked_add(numerator)) {
        Some(d) => mul_div(numerator, p, d, true),
        // Match the pool's overflow branch, including its intermediate floor.
        None => Some(numerator.div_ceil((numerator / p).checked_add(paid)?)),
    }
}

fn cross(liquidity: u128, net: i128, down: bool) -> Option<u128> {
    if net.is_negative() ^ down {
        liquidity.checked_sub(net.unsigned_abs())
    } else {
        liquidity.checked_add(net.unsigned_abs())
    }
}

// V3 restarts a swap step at the end of each bitmap word, even in the
// absence of initialized ticks. Dropping those steps changes fee rounding.
fn word_edge(tick: i32, spacing: i32, down: bool) -> i32 {
    let compressed = tick.div_euclid(spacing);
    if down {
        compressed.div_euclid(256) * 256 * spacing
    } else {
        ((compressed + 1).div_euclid(256) * 256 + 255) * spacing
    }
}

/// Quote an exact input on a pool with the canonical V3 fee/spacing schedule.
pub fn get_amount_out(
    state: State,
    ticks: &[Tick],
    zero_for_one: bool,
    amount: U256,
    fee_ppm: u32,
) -> Option<(U256, State)> {
    let spacing = match fee_ppm {
        100 => 1,
        500 => 10,
        3000 => 60,
        10000 => 200,
        _ => return None,
    };
    get_amount_out_with_spacing(state, ticks, zero_for_one, amount, fee_ppm, spacing)
}

/// The caller must supply a strictly ascending, complete tick snapshot for the
/// loaded interval. Include its two outer limits with net zero if uninitialized.
/// Missing data, invalid liquidity or any unspent input reject the whole quote.
pub fn get_amount_out_with_spacing(
    mut state: State,
    ticks: &[Tick],
    zero_for_one: bool,
    mut amount: U256,
    fee_ppm: u32,
    spacing: i32,
) -> Option<(U256, State)> {
    let down = zero_for_one;
    let lo = ticks.first()?.index;
    let hi = ticks.last()?.index;
    if !(1..16384).contains(&spacing)
        || fee_ppm >= PPM
        || amount.bit_len() > 255
        || lo < -MAX_TICK
        || hi > MAX_TICK
        || lo >= hi
        || !(-MAX_TICK..MAX_TICK).contains(&state.tick)
        || !(lo - 1..=hi).contains(&state.tick)
        || state.sqrt_price_x96 < sqrt_at_tick(state.tick)?
        || state.sqrt_price_x96 > sqrt_at_tick(state.tick + 1)?
        || (state.tick < lo && state.sqrt_price_x96 != sqrt_at_tick(lo)?)
        || (state.tick == hi && state.sqrt_price_x96 != sqrt_at_tick(hi)?)
    {
        return None;
    }
    let retained = U256::from(PPM - fee_ppm);
    let mut out = U256::ZERO;
    let mut cursor = ticks.partition_point(|t| t.index <= state.tick);
    while !amount.is_zero() {
        let boundary = if down {
            ticks.get(cursor.checked_sub(1)?)?
        } else {
            ticks.get(cursor)?
        };
        let edge = word_edge(state.tick, spacing, down);
        let index = if down {
            boundary.index.max(edge)
        } else {
            boundary.index.min(edge)
        };
        if (down && index > state.tick) || (!down && index <= state.tick) {
            return None;
        }
        let start = state.sqrt_price_x96;
        let mut target = sqrt_at_tick(index)?;
        // ExactInput's zero price limit defaults to one unit inside each bound.
        if index == -MAX_TICK {
            target += U256::ONE;
        } else if index == MAX_TICK {
            target -= U256::ONE;
        }
        if (down && start < target) || (!down && start > target) {
            return None;
        }
        let available = mul_div(amount, retained, U256::from(PPM), false)?;
        let required = delta(start, target, state.liquidity, down, true)?;
        let reached = available >= required;
        let end = if reached {
            let fee = mul_div(required, U256::from(fee_ppm), retained, true)?;
            amount = amount.checked_sub(required.checked_add(fee)?)?;
            target
        } else {
            // The residual, including rounding dust, is retained as fee.
            amount = U256::ZERO;
            next_price(start, state.liquidity, available, down)?
        };
        out = out.checked_add(delta(start, end, state.liquidity, !down, false)?)?;
        state.sqrt_price_x96 = end;
        if reached && index.unsigned_abs() != MAX_TICK as u32 {
            if index == boundary.index {
                state.liquidity = cross(state.liquidity, boundary.net, down)?;
                cursor = if down { cursor - 1 } else { cursor + 1 };
            }
            state.tick = if down { index - 1 } else { index };
        } else {
            if !amount.is_zero() {
                return None;
            }
            if start != end {
                state.tick = tick_at_sqrt(end)?;
            }
        }
    }
    Some((out, state))
}

#[cfg(test)]
mod tests {
    use super::*;
    const START: State = State {
        sqrt_price_x96: Q96,
        tick: 0,
        liquidity: 1_000_000_000_000,
    };
    const fn tick(index: i32, net: i128) -> Tick {
        Tick { index, net }
    }
    const WIDE: [Tick; 2] = [tick(-1000, 0), tick(1000, 0)];

    #[test]
    fn canonical_tick_endpoints_and_inverse() {
        assert_eq!(sqrt_at_tick(-MAX_TICK), Some(U256::from(4295128739u64)));
        assert_eq!(sqrt_at_tick(0), Some(Q96));
        assert_eq!(
            sqrt_at_tick(MAX_TICK),
            Some(
                "1461446703485210103287273052203988822378723970342"
                    .parse()
                    .unwrap()
            )
        );
        assert_eq!(sqrt_at_tick(i32::MIN), None);
        for i in [
            -MAX_TICK,
            -887271,
            -500000,
            -50,
            -1,
            0,
            1,
            50,
            500000,
            MAX_TICK - 1,
        ] {
            assert_eq!(tick_at_sqrt(sqrt_at_tick(i).unwrap()), Some(i));
            assert_eq!(
                tick_at_sqrt(sqrt_at_tick(i + 1).unwrap() - U256::ONE),
                Some(i)
            );
        }
    }

    // Raw-unit vectors computed independently with a 150-digit decimal price
    // and integer floor/ceil deltas for each range.
    #[test]
    fn one_range_price_rounding_and_size_impact() {
        for (down, expected_price, expected_tick) in [
            (true, 79149053035755100370723412286u128, -20),
            (false, 79307351062697344798968697514u128, 19),
        ] {
            let (out, state) =
                get_amount_out(START, &WIDE, down, U256::from(1_000_000_000), 500).unwrap();
            assert_eq!(out, U256::from(998_501_997));
            assert_eq!(state.sqrt_price_x96, U256::from(expected_price));
            assert_eq!(state.tick, expected_tick);
            let larger = get_amount_out(START, &WIDE, down, U256::from(5_000_000_000u64), 500)
                .unwrap()
                .0;
            assert!(larger < out * U256::from(5));
        }
    }

    #[test]
    fn multiple_crossings_apply_signed_liquidity_in_both_directions() {
        let levels = [
            tick(-100, 0),
            tick(-20, -400_000_000_000),
            tick(-10, 600_000_000_000),
            tick(10, -600_000_000_000),
            tick(20, 400_000_000_000),
            tick(100, 0),
        ];
        for (down, sqrt, active_tick) in [
            (true, 79119410902234110527888006409u128, -28),
            (false, 79337063608109258492686680322u128, 27),
        ] {
            let (out, state) =
                get_amount_out(START, &levels, down, U256::from(1_000_000_000), 500).unwrap();
            assert_eq!(out, U256::from(998_240_588));
            assert_eq!(
                state,
                State {
                    sqrt_price_x96: U256::from(sqrt),
                    liquidity: 800_000_000_000,
                    tick: active_tick
                }
            );
        }
    }

    #[test]
    fn empty_bitmap_words_still_affect_fee_rounding() {
        let amount = U256::from(20_000_000_000u64);
        for (down, sqrt) in [
            (true, 77674821435321097052566298390u128),
            (false, 80812567308091366600670628419u128),
        ] {
            let (out, state) = get_amount_out(START, &WIDE, down, amount, 100).unwrap();
            assert_eq!(out, U256::from(19_605_920_794u64));
            assert_eq!(state.sqrt_price_x96, U256::from(sqrt));
        }
        assert_eq!(word_edge(-1, 10, true), -2560);
        assert_eq!(word_edge(-1, 10, false), 2550);
    }

    #[test]
    fn exact_boundary_exhaustion_and_reverse() {
        let levels = [tick(-10, 1_000_000_000_000), tick(10, -1_000_000_000_000)];
        let amount = U256::from(500_350_187);
        for down in [true, false] {
            let (_, end) = get_amount_out(START, &levels, down, amount, 500).unwrap();
            assert_eq!(end.tick, if down { -11 } else { 10 });
            assert_eq!(end.liquidity, 0);
            assert!(get_amount_out(START, &levels, down, amount + U256::ONE, 500).is_none());
            let (_, back) = get_amount_out(end, &levels, !down, U256::from(1000), 500).unwrap();
            assert_eq!(back.liquidity, START.liquidity);
        }
    }

    #[test]
    fn empty_region_can_be_traversed_but_unfilled_swaps_are_rejected() {
        let empty = State {
            liquidity: 0,
            ..START
        };
        let levels = [tick(-10, 0), tick(10, 1_000_000_000_000), tick(100, 0)];
        let amount = U256::from(1_000_000_000);
        let (out, end) = get_amount_out(empty, &levels, false, amount, 500).unwrap();
        assert_eq!(out, U256::from(997_504_542));
        assert_eq!(end.tick, 29);
        assert!(get_amount_out(empty, &levels, true, amount, 500).is_none());
        assert!(get_amount_out(START, &[], true, amount, 500).is_none());
        assert!(get_amount_out(START, &WIDE, true, U256::MAX, 500).is_none());
        let invalid = [tick(-10, i128::MAX), tick(10, i128::MIN)];
        assert!(get_amount_out(START, &invalid, false, amount, 500).is_none());
        assert!(get_amount_out(START, &invalid, true, amount, 500).is_none());
    }

    #[test]
    fn full_precision_and_overflow_path() {
        let p = sqrt_at_tick(800_000).unwrap();
        let paid = U256::ONE << 135usize;
        let l = u128::MAX;
        assert!(p.checked_mul(paid).is_none());
        let numerator = U256::from(l) << 96usize;
        let next = next_price(p, l, paid, true).unwrap();
        assert_eq!(next, numerator.div_ceil(numerator / p + paid));
        assert!(delta(p, next, l, true, true).unwrap() <= paid);
        assert!(delta(p, next, l, false, false).unwrap().bit_len() > 128);
    }
}

// Single-threaded harness. Measure rank only, excluding setup and serialization.
use homebase::{graph::Evaluation, paper::Paper};
use ruint::aliases::U256;
use std::{
    alloc::{GlobalAlloc, Layout, System},
    hint::black_box,
    sync::atomic::{AtomicU64, Ordering::Relaxed},
    time::Instant,
};
struct Count;
static ALLOCS: AtomicU64 = AtomicU64::new(0);
unsafe impl GlobalAlloc for Count {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) }
    }
}
#[global_allocator]
static ALLOC: Count = Count;
fn main() {
    let mut p = Paper::new("GBPe", 1);
    let mut buf = vec![Evaluation::default(); p.book.routes.len()];
    let mut samples = Vec::with_capacity(10000);
    let mut allocs = 0;
    for i in 0..10000 {
        p.advance(i);
        let before = ALLOCS.load(Relaxed);
        let start = Instant::now();
        black_box(p.book.rank(black_box(U256::from(1000000000)), &mut buf));
        let dur = start.elapsed().as_nanos();
        allocs += ALLOCS.load(Relaxed) - before;
        samples.push(dur)
    }
    samples.sort_unstable();
    println!(
        "{} routes x 10000 evaluations | p50 {} ns | p99 {} ns | {} heap allocations",
        buf.len(),
        samples[5000],
        samples[9900],
        allocs
    );
    assert_eq!(allocs, 0);
}

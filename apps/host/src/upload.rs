use crate::library::CHUNK;
use tokio::time::{Duration, Instant, sleep};

// Fixed-point payload credit. Keep fractional bytes even for short final pieces.
const SCALE: u64 = 1_000_000_000;
const BURST: u64 = CHUNK as u64 * SCALE;

pub struct Upload {
    bytes_per_second: u64,
    credit: u64,
    last: Instant,
}

impl Upload {
    pub fn new(kib: u32) -> Self {
        Self {
            bytes_per_second: u64::from(kib) * 1024,
            credit: BURST,
            last: Instant::now(),
        }
    }

    fn reserve(&mut self, bytes: usize, now: Instant) -> Option<Duration> {
        // The minimum allowed rate refills the whole bucket in one second.
        let elapsed = now.duration_since(self.last).min(Duration::from_secs(1));
        self.last = now;
        self.credit = BURST.min(self.credit + elapsed.as_nanos() as u64 * self.bytes_per_second);
        let cost = bytes as u64 * SCALE;
        if cost > self.credit {
            return Some(Duration::from_nanos(
                (cost - self.credit).div_ceil(self.bytes_per_second),
            ));
        }
        self.credit -= cost;
        None
    }

    pub async fn admit(&mut self, bytes: usize) {
        while let Some(wait) = self.reserve(bytes, Instant::now()) {
            sleep(wait).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readers_share_one_burst_and_only_pay_for_actual_piece_lengths() {
        let mut rate = Upload::new(256);
        let start = rate.last;
        let at = |ms| start + Duration::from_millis(ms);
        assert_eq!(rate.reserve(CHUNK - 37, start), None);
        assert_eq!(rate.reserve(37, start), None);
        assert_eq!(rate.reserve(CHUNK, start), Some(Duration::from_secs(1)));
        assert_eq!(rate.reserve(CHUNK, at(999)), Some(Duration::from_millis(1)));
        assert_eq!(rate.reserve(CHUNK, at(1000)), None);
        assert_eq!(rate.reserve(CHUNK / 2, at(1500)), None);
        assert_eq!(rate.reserve(CHUNK, at(60000)), None);
        assert_eq!(rate.reserve(1, at(60000)), Some(Duration::from_nanos(3815)));
    }

    #[test]
    fn fractional_fast_refills_round_wait_up() {
        let mut rate = Upload::new(65536);
        let now = rate.last;
        assert_eq!(rate.reserve(CHUNK, now), None);
        let wait = rate.reserve(CHUNK, now).unwrap();
        assert_eq!(wait, Duration::from_nanos(3906250));
        assert_eq!(rate.reserve(CHUNK, now + wait), None);
    }
}

//! Shuffling a queue, and putting it back in order. An order lists, for each new
//! place, the place its track has now.

use crate::plex::Track;

pub fn is_on(tracks: &[Track]) -> bool {
    tracks.iter().any(|t| t.home.is_some())
}

/// Mixes the tracks from this place on. `random` gives a number below its argument.
pub fn mixed(count: usize, from: usize, mut random: impl FnMut(usize) -> usize) -> Vec<usize> {
    let mut order: Vec<usize> = (0..count).collect();
    for i in (from + 1..count).rev() {
        order.swap(i, from + random(i - from + 1));
    }
    order
}

/// Remembers where every track belongs, unless that is known already.
pub fn remember(tracks: &mut [Track]) {
    if !is_on(tracks) {
        for (i, t) in tracks.iter_mut().enumerate() {
            t.home = Some(i);
        }
    }
}

/// The order from before the shuffle. Tracks added since stay behind the one they followed.
pub fn restored(tracks: &[Track]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..tracks.len()).collect();
    order.sort_by_key(|i| tracks[*i].home);
    order
}

/// Gives tracks that are about to be added at this place somewhere to belong.
pub fn settle(tracks: &[Track], at: usize, new: &mut [Track]) {
    let home = match at {
        _ if !is_on(tracks) => None,
        0 => Some(0),
        at if at >= tracks.len() => tracks.iter().filter_map(|t| t.home).max().map(|h| h + 1),
        at => tracks[at - 1].home,
    };
    for t in new {
        t.home = home;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue(names: &str) -> Vec<Track> {
        let track = |c: char| Track { id: c.to_string(), ..Track::default() };
        names.chars().map(track).collect()
    }

    fn arrange(tracks: &[Track], order: &[usize]) -> Vec<Track> {
        order.iter().map(|i| tracks[*i].clone()).collect()
    }

    fn names(tracks: &[Track]) -> String {
        tracks.iter().map(|t| t.id.as_str()).collect()
    }

    #[test]
    fn only_what_is_still_to_come_is_mixed_and_nothing_is_lost() {
        let mut seed = 1usize;
        for _ in 0..200 {
            let mut order = mixed(9, 3, |n| {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                (seed >> 33) % n
            });
            assert_eq!(order[..3], [0, 1, 2]);
            order.sort();
            assert_eq!(order, (0..9).collect::<Vec<_>>());
        }
        assert_eq!(mixed(3, 3, |_| 0), [0, 1, 2]);
        assert_eq!(mixed(3, 4, |_| 0), [0, 1, 2]);
        assert!(mixed(0, 0, |_| 0).is_empty());
    }

    #[test]
    fn the_old_order_comes_back_with_later_additions_in_place() {
        let mut q = queue("abcdef");
        remember(&mut q);
        q = arrange(&q, &[0, 4, 2, 5, 1, 3]);
        assert_eq!(names(&q), "aecfbd");
        // Two to play right after "e", and one at the end.
        let mut next = queue("xy");
        settle(&q, 2, &mut next);
        q.splice(2..2, next);
        let mut last = queue("z");
        settle(&q, q.len(), &mut last);
        q.extend(last);
        assert_eq!(names(&q), "aexycfbdz");
        remember(&mut q); // shuffling again keeps the first order
        assert_eq!(names(&arrange(&q, &restored(&q))), "abcdexyfz");
    }

    #[test]
    fn a_queue_in_order_stays_as_it_is() {
        let (q, mut new) = (queue("abc"), queue("x"));
        settle(&q, 1, &mut new);
        assert!(!is_on(&q) && new[0].home.is_none());
        assert_eq!(restored(&q), [0, 1, 2]);
    }
}

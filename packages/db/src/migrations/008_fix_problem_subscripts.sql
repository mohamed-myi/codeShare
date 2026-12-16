-- AC-L46a, AC-XE7 (R-23): seed problem text writes subscripts as a_i, start_i,
-- x_1 and s_k. The seed skips existing slugs and deploys run only migrations,
-- so this sets the corrected description and constraints on rows seeded before
-- the fix. The values equal the seed fixtures exactly; a unit test compares them.
-- Only curated rows change, so an imported problem that shares a seed slug keeps its text.

UPDATE problems
SET
  description = $txt$There are `n` cities connected by some number of flights. You are given an array `flights` where `flights[i] = [from_i, to_i, price_i]` indicates that there is a flight from city `from_i` to city `to_i` with cost `price_i`.

You are also given three integers `src`, `dst`, and `k`, return the cheapest price from `src` to `dst` with at most `k` stops. If there is no such route, return `-1`.$txt$,
  constraints = ARRAY[
    $txt$1 <= n <= 100$txt$,
    $txt$0 <= flights.length <= (n * (n - 1) / 2)$txt$,
    $txt$flights[i].length == 3$txt$,
    $txt$0 <= from_i, to_i < n$txt$,
    $txt$from_i != to_i$txt$,
    $txt$1 <= price_i <= 10^4$txt$,
    $txt$There will not be any multiple flights between two cities.$txt$,
    $txt$0 <= src, dst, k < n$txt$,
    $txt$src != dst$txt$
  ]::text[]
WHERE slug = 'cheapest-flights-within-k-stops' AND source = 'curated';

UPDATE problems
SET
  description = $txt$There are a total of `numCourses` courses you have to take, labeled from `0` to `numCourses - 1`. You are given an array `prerequisites` where `prerequisites[i] = [a_i, b_i]` indicates that you must take course `b_i` first if you want to take course `a_i`.

For example, the pair `[0, 1]`, indicates that to take course `0` you have to first take course `1`.

Return `true` if you can finish all courses. Otherwise, return `false`.$txt$,
  constraints = ARRAY[
    $txt$1 <= numCourses <= 2000$txt$,
    $txt$0 <= prerequisites.length <= 5000$txt$,
    $txt$prerequisites[i].length == 2$txt$,
    $txt$0 <= a_i, b_i < numCourses$txt$,
    $txt$All the pairs prerequisites[i] are unique.$txt$
  ]::text[]
WHERE slug = 'course-schedule' AND source = 'curated';

UPDATE problems
SET
  description = $txt$There are a total of `numCourses` courses you have to take, labeled from `0` to `numCourses - 1`. You are given an array `prerequisites` where `prerequisites[i] = [a_i, b_i]` indicates that you must take course `b_i` first if you want to take course `a_i`.

Return the ordering of courses you should take to finish all courses. If there are many valid answers, return any of them. If it is impossible to finish all courses, return an empty array.$txt$,
  constraints = ARRAY[
    $txt$1 <= numCourses <= 2000$txt$,
    $txt$0 <= prerequisites.length <= numCourses * (numCourses - 1)$txt$,
    $txt$prerequisites[i].length == 2$txt$,
    $txt$0 <= a_i, b_i < numCourses$txt$,
    $txt$a_i != b_i$txt$,
    $txt$All the pairs [a_i, b_i] are distinct.$txt$
  ]::text[]
WHERE slug = 'course-schedule-ii' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given `n` nodes labeled from `0` to `n - 1` and a list of undirected edges (each edge is a pair of nodes), write a function to check whether these edges make up a valid tree.

A valid tree has exactly `n - 1` edges and is fully connected (all nodes are reachable from any node).$txt$,
  constraints = ARRAY[
    $txt$1 <= n <= 2000$txt$,
    $txt$0 <= edges.length <= 5000$txt$,
    $txt$edges[i].length == 2$txt$,
    $txt$0 <= a_i, b_i < n$txt$,
    $txt$a_i != b_i$txt$,
    $txt$There are no repeated edges.$txt$
  ]::text[]
WHERE slug = 'graph-valid-tree' AND source = 'curated';

UPDATE problems
SET
  description = $txt$You are given an array of non-overlapping intervals `intervals` where `intervals[i] = [start_i, end_i]` represent the start and the end of the `i`th interval and `intervals` is sorted in ascending order by `start_i`. You are also given an interval `newInterval = [start, end]` that represents the start and end of another interval.

Insert `newInterval` into `intervals` such that `intervals` is still sorted in ascending order by `start_i` and `intervals` still does not have any overlapping intervals (merge overlapping intervals if necessary).

Return `intervals` after the insertion.$txt$,
  constraints = ARRAY[
    $txt$0 <= intervals.length <= 10^4$txt$,
    $txt$intervals[i].length == 2$txt$,
    $txt$0 <= start_i <= end_i <= 10^5$txt$,
    $txt$intervals is sorted by start_i in ascending order.$txt$,
    $txt$newInterval.length == 2$txt$,
    $txt$0 <= start <= end <= 10^5$txt$
  ]::text[]
WHERE slug = 'insert-interval' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given strings `s1`, `s2`, and `s3`, find whether `s3` is formed by an interleaving of `s1` and `s2`.

An interleaving of two strings `s` and `t` is a configuration where `s` and `t` are divided into `n` and `m` substrings respectively, such that:

- `s = s_1 + s_2 + ... + s_n`
- `t = t_1 + t_2 + ... + t_m`
- `|n - m| <= 1`
- The interleaving is `s_1 + t_1 + s_2 + t_2 + s_3 + t_3 + ...` or `t_1 + s_1 + t_2 + s_2 + t_3 + s_3 + ...`

Note: `a + b` is the concatenation of strings `a` and `b`.$txt$,
  constraints = ARRAY[
    $txt$0 <= s1.length, s2.length <= 100$txt$,
    $txt$0 <= s3.length <= 200$txt$,
    $txt$s1, s2, and s3 consist of lowercase English letters.$txt$
  ]::text[]
WHERE slug = 'interleaving-string' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given an array of `points` where `points[i] = [x_i, y_i]` represents a point on the X-Y plane and an integer `k`, return the `k` closest points to the origin `(0, 0)`.

The distance between two points on the X-Y plane is the Euclidean distance (i.e., `sqrt(x_1^2 + y_1^2)`).

You may return the answer in any order. The answer is guaranteed to be unique (except for the order that it is in).$txt$,
  constraints = ARRAY[
    $txt$1 <= k <= points.length <= 10^4$txt$,
    $txt$-10^4 <= x_i, y_i <= 10^4$txt$
  ]::text[]
WHERE slug = 'k-closest-points-to-origin' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given an array of meeting time `intervals` where `intervals[i] = [start_i, end_i]`, determine if a person could attend all meetings.

Return `true` if the person can attend all meetings without any overlap, `false` otherwise.$txt$,
  constraints = ARRAY[
    $txt$0 <= intervals.length <= 10^4$txt$,
    $txt$intervals[i].length == 2$txt$,
    $txt$0 <= start_i < end_i <= 10^6$txt$
  ]::text[]
WHERE slug = 'meeting-rooms' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given an array of meeting time `intervals` where `intervals[i] = [start_i, end_i]`, return the minimum number of conference rooms required.

A meeting room is required for each meeting. If two meetings overlap, they need separate rooms. Meetings that end at the same time another starts do not overlap.$txt$,
  constraints = ARRAY[
    $txt$1 <= intervals.length <= 10^4$txt$,
    $txt$0 <= start_i < end_i <= 10^6$txt$
  ]::text[]
WHERE slug = 'meeting-rooms-ii' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given an array of `intervals` where `intervals[i] = [start_i, end_i]`, merge all overlapping intervals, and return an array of the non-overlapping intervals that cover all the intervals in the input.$txt$,
  constraints = ARRAY[
    $txt$1 <= intervals.length <= 10^4$txt$,
    $txt$intervals[i].length == 2$txt$,
    $txt$0 <= start_i <= end_i <= 10^4$txt$
  ]::text[]
WHERE slug = 'merge-intervals' AND source = 'curated';

UPDATE problems
SET
  description = $txt$A triplet is an array of three integers. You are given a 2D integer array `triplets`, where `triplets[i] = [a_i, b_i, c_i]` describes the `i`th triplet. You are also given an integer array `target = [x, y, z]` that describes the triplet you want to obtain.

To obtain `target`, you may apply the following operation on `triplets` any number of times (possibly zero):

- Choose two indices (0-indexed) `i` and `j` (`i != j`) and update `triplets[j]` to become `[max(a_i, a_j), max(b_i, b_j), max(c_i, c_j)]`.

Return `true` if it is possible to obtain the `target` triplet `[x, y, z]` as an element of `triplets`, or `false` otherwise.$txt$,
  constraints = ARRAY[
    $txt$1 <= triplets.length <= 10^5$txt$,
    $txt$triplets[i].length == target.length == 3$txt$,
    $txt$1 <= a_i, b_i, c_i, x, y, z <= 1000$txt$
  ]::text[]
WHERE slug = 'merge-triplets-to-form-target-triplet' AND source = 'curated';

UPDATE problems
SET
  description = $txt$You are given an array `points` representing integer coordinates of some points on a 2D-plane, where `points[i] = [x_i, y_i]`.

The cost of connecting two points `[x_i, y_i]` and `[x_j, y_j]` is the Manhattan distance between them: `|x_i - x_j| + |y_i - y_j|`, where `|val|` denotes the absolute value of `val`.

Return the minimum cost to make all points connected. All points are connected if there is exactly one simple path between any two points.$txt$,
  constraints = ARRAY[
    $txt$1 <= points.length <= 1000$txt$,
    $txt$-10^6 <= x_i, y_i <= 10^6$txt$,
    $txt$All pairs (x_i, y_i) are distinct.$txt$
  ]::text[]
WHERE slug = 'min-cost-to-connect-all-points' AND source = 'curated';

UPDATE problems
SET
  description = $txt$You are given a 2D integer array `intervals`, where `intervals[i] = [left_i, right_i]` describes the `i`th interval starting at `left_i` and ending at `right_i` (inclusive). The size of an interval is defined as the number of integers it contains, or more formally `right_i - left_i + 1`.

You are also given an integer array `queries`. The answer to the `j`th query is the size of the smallest interval `i` such that `left_i <= queries[j] <= right_i`. If no such interval exists, the answer is `-1`.

Return an array containing the answers to the queries.$txt$,
  constraints = ARRAY[
    $txt$1 <= intervals.length <= 10^5$txt$,
    $txt$1 <= queries.length <= 10^5$txt$,
    $txt$intervals[i].length == 2$txt$,
    $txt$1 <= left_i <= right_i <= 10^7$txt$,
    $txt$1 <= queries[j] <= 10^7$txt$
  ]::text[]
WHERE slug = 'minimum-interval-to-include-each-query' AND source = 'curated';

UPDATE problems
SET
  description = $txt$You are given a network of `n` nodes, labeled from `1` to `n`. You are also given `times`, a list of travel times as directed edges `times[i] = (u_i, v_i, w_i)`, where `u_i` is the source node, `v_i` is the target node, and `w_i` is the time it takes for a signal to travel from source to target.

We will send a signal from a given node `k`. Return the minimum time it takes for all of the `n` nodes to receive the signal. If it is impossible for all the `n` nodes to receive the signal, return `-1`.$txt$,
  constraints = ARRAY[
    $txt$1 <= k <= n <= 100$txt$,
    $txt$1 <= times.length <= 6000$txt$,
    $txt$times[i].length == 3$txt$,
    $txt$1 <= u_i, v_i <= n$txt$,
    $txt$u_i != v_i$txt$,
    $txt$0 <= w_i <= 100$txt$,
    $txt$All the pairs (u_i, v_i) are unique. (i.e., no multiple edges.)$txt$
  ]::text[]
WHERE slug = 'network-delay-time' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given an array of intervals `intervals` where `intervals[i] = [start_i, end_i]`, return the minimum number of intervals you need to remove to make the rest of the intervals non-overlapping.

Note that intervals which only touch at a point are non-overlapping. For example, `[1, 2]` and `[2, 3]` are non-overlapping.$txt$,
  constraints = ARRAY[
    $txt$1 <= intervals.length <= 10^5$txt$,
    $txt$intervals[i].length == 2$txt$,
    $txt$-5 * 10^4 <= start_i < end_i <= 5 * 10^4$txt$
  ]::text[]
WHERE slug = 'non-overlapping-intervals' AND source = 'curated';

UPDATE problems
SET
  description = $txt$You have a graph of `n` nodes. You are given an integer `n` and an array `edges` where `edges[i] = [a_i, b_i]` indicates that there is an edge between `a_i` and `b_i` in the graph.

Return the number of connected components in the graph.$txt$,
  constraints = ARRAY[
    $txt$1 <= n <= 2000$txt$,
    $txt$1 <= edges.length <= 5000$txt$,
    $txt$edges[i].length == 2$txt$,
    $txt$0 <= a_i <= b_i < n$txt$,
    $txt$a_i != b_i$txt$,
    $txt$There are no repeated edges.$txt$
  ]::text[]
WHERE slug = 'number-of-connected-components-in-an-undirected-graph' AND source = 'curated';

UPDATE problems
SET
  description = $txt$There is an `m x n` rectangular island that borders both the Pacific Ocean and the Atlantic Ocean. The Pacific Ocean touches the island's left and top edges, and the Atlantic Ocean touches the island's right and bottom edges.

The island is partitioned into a grid of square cells. You are given an `m x n` integer matrix `heights` where `heights[r][c]` represents the height above sea level of the cell at coordinate `(r, c)`.

The island receives a lot of rain, and the rain water can flow to neighboring cells directly north, south, east, and west if the neighboring cell's height is less than or equal to the current cell's height. Water can flow from any cell adjacent to an ocean into the ocean.

Return a 2D list of grid coordinates `result` where `result[i] = [r_i, c_i]` denotes that rain water can flow from cell `(r_i, c_i)` to both the Pacific and Atlantic oceans.$txt$,
  constraints = ARRAY[
    $txt$m == heights.length$txt$,
    $txt$n == heights[r].length$txt$,
    $txt$1 <= m, n <= 200$txt$,
    $txt$0 <= heights[r][c] <= 10^5$txt$
  ]::text[]
WHERE slug = 'pacific-atlantic-water-flow' AND source = 'curated';

UPDATE problems
SET
  description = $txt$You are given a list of airline `tickets` where `tickets[i] = [from_i, to_i]` represent the departure and the arrival airports of one flight. Reconstruct the itinerary in order and return it.

All of the tickets belong to a man who departs from `"JFK"`, thus, the itinerary must begin with `"JFK"`. If there are multiple valid itineraries, you should return the itinerary that has the smallest lexical order when read as a single string.

You may assume all tickets form at least one valid itinerary. You must use all the tickets once and only once.$txt$,
  constraints = ARRAY[
    $txt$1 <= tickets.length <= 300$txt$,
    $txt$tickets[i].length == 2$txt$,
    $txt$from_i.length == 3$txt$,
    $txt$to_i.length == 3$txt$,
    $txt$from_i and to_i consist of uppercase English letters.$txt$,
    $txt$from_i != to_i$txt$
  ]::text[]
WHERE slug = 'reconstruct-itinerary' AND source = 'curated';

UPDATE problems
SET
  description = $txt$In this problem, a tree is an undirected graph that is connected and has no cycles.

You are given a graph that started as a tree with `n` nodes labeled from `1` to `n`, with one additional edge added. The added edge has two different vertices chosen from `1` to `n`, and is not an edge that already existed. The graph is given as an array `edges` of length `n` where `edges[i] = [a_i, b_i]` indicates that there is an edge between nodes `a_i` and `b_i` in the graph.

Return an edge that can be removed so that the resulting graph is a tree of `n` nodes. If there are multiple answers, return the answer that occurs last in the input.$txt$,
  constraints = ARRAY[
    $txt$n == edges.length$txt$,
    $txt$3 <= n <= 1000$txt$,
    $txt$edges[i].length == 2$txt$,
    $txt$1 <= a_i < b_i <= edges.length$txt$,
    $txt$a_i != b_i$txt$,
    $txt$There are no repeated edges.$txt$,
    $txt$The given graph is connected.$txt$
  ]::text[]
WHERE slug = 'redundant-connection' AND source = 'curated';

UPDATE problems
SET
  description = $txt$You are given the head of a singly linked-list. The list can be represented as:

`L_0 -> L_1 -> ... -> L_(n-1) -> L_n`

Reorder the list to be on the following form:

`L_0 -> L_n -> L_1 -> L_(n-1) -> L_2 -> L_(n-2) -> ...`

You may not modify the values in the list's nodes. Only nodes themselves may be changed.$txt$,
  constraints = ARRAY[
    $txt$The number of nodes in the list is in the range [1, 5 * 10^4].$txt$,
    $txt$1 <= Node.val <= 1000$txt$
  ]::text[]
WHERE slug = 'reorder-list' AND source = 'curated';

UPDATE problems
SET
  description = $txt$A transformation sequence from word `beginWord` to word `endWord` using a dictionary `wordList` is a sequence of words `beginWord -> s_1 -> s_2 -> ... -> s_k` such that:

- Every adjacent pair of words differs by a single letter.
- Every `s_i` for `1 <= i <= k` is in `wordList`. Note that `beginWord` does not need to be in `wordList`.
- `s_k == endWord`

Given two words, `beginWord` and `endWord`, and a dictionary `wordList`, return the number of words in the shortest transformation sequence from `beginWord` to `endWord`, or `0` if no such sequence exists.$txt$,
  constraints = ARRAY[
    $txt$1 <= beginWord.length <= 10$txt$,
    $txt$endWord.length == beginWord.length$txt$,
    $txt$1 <= wordList.length <= 5000$txt$,
    $txt$wordList[i].length == beginWord.length$txt$,
    $txt$beginWord, endWord, and wordList[i] consist of lowercase English letters.$txt$,
    $txt$beginWord != endWord$txt$,
    $txt$All the words in wordList are unique.$txt$
  ]::text[]
WHERE slug = 'word-ladder' AND source = 'curated';

UPDATE problems
SET
  description = $txt$Given a 1-indexed array of integers `numbers` that is already sorted in non-decreasing order, find two numbers such that they add up to a specific `target` number.

Return the indices of the two numbers, `index_1` and `index_2`, added by one as an integer array `[index_1, index_2]` of length 2.

You may not use the same element twice. Your solution must use only constant extra space.$txt$,
  constraints = ARRAY[
    $txt$2 <= numbers.length <= 3 * 10^4$txt$,
    $txt$-1000 <= numbers[i] <= 1000$txt$,
    $txt$numbers is sorted in non-decreasing order.$txt$,
    $txt$-1000 <= target <= 1000$txt$,
    $txt$The tests are generated such that there is exactly one solution.$txt$
  ]
WHERE slug = 'two-sum-ii-input-array-is-sorted' AND source = 'curated';

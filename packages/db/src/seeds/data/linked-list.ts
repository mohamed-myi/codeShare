import type { ProblemFixture } from "./types.js";

export const linkedListProblems: ProblemFixture[] = [
  {
    problem: {
      slug: "reverse-linked-list",
      title: "Reverse Linked List",
      difficulty: "easy",
      category: "Linked List",
      description:
        "Given the `head` of a singly linked list, reverse the list, and return the reversed list.",
      constraints: [
        "The number of nodes in the list is the range [0, 5000].",
        "-5000 <= Node.val <= 5000",
      ],
      solution:
        "Iterate through the list maintaining three pointers: prev, curr, and next. At each step, reverse the current node's pointer to point to prev, then advance all three pointers.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/reverse-linked-list/",
    },
    testCases: [
      {
        input: { head: [1, 2, 3, 4, 5] },
        expectedOutput: [5, 4, 3, 2, 1],
        isVisible: true,
        orderIndex: 0,
      },
      { input: { head: [1, 2] }, expectedOutput: [2, 1], isVisible: true, orderIndex: 1 },
      { input: { head: [] }, expectedOutput: [], isVisible: true, orderIndex: 2 },
      { input: { head: [1] }, expectedOutput: [1], isVisible: false, orderIndex: 3 },
      { input: { head: [1, 2, 3] }, expectedOutput: [3, 2, 1], isVisible: false, orderIndex: 4 },
      { input: { head: [0, 0, 0] }, expectedOutput: [0, 0, 0], isVisible: false, orderIndex: 5 },
      { input: { head: [-1, 0, 1] }, expectedOutput: [1, 0, -1], isVisible: false, orderIndex: 6 },
      {
        input: { head: [5000, -5000] },
        expectedOutput: [-5000, 5000],
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, val=0, next=None):\n#         self.val = val\n#         self.next = next\nclass Solution:\n    def reverseList(self, head: Optional[ListNode]) -> Optional[ListNode]:\n        pass",
      methodName: "reverseList",
      parameterNames: ["head"],
    },
    hints: [
      {
        hintText:
          "Iterate through the list and reverse each node's pointer direction. Keep track of the previous node so you can point the current node's next to it.",
        orderIndex: 0,
      },
    ],
  },
  {
    problem: {
      slug: "merge-two-sorted-lists",
      title: "Merge Two Sorted Lists",
      difficulty: "easy",
      category: "Linked List",
      description:
        "You are given the heads of two sorted linked lists `list1` and `list2`.\n\nMerge the two lists into one sorted list. The list should be made by splicing together the nodes of the first two lists.\n\nReturn the head of the merged linked list.",
      constraints: [
        "The number of nodes in both lists is in the range [0, 50].",
        "-100 <= Node.val <= 100",
        "Both list1 and list2 are sorted in non-decreasing order.",
      ],
      solution:
        "Use a dummy head node. Compare the front of both lists, append the smaller node to the merged list, and advance that list's pointer. After one list is exhausted, append the remainder of the other.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/merge-two-sorted-lists/",
    },
    testCases: [
      {
        input: { list1: [1, 2, 4], list2: [1, 3, 4] },
        expectedOutput: [1, 1, 2, 3, 4, 4],
        isVisible: true,
        orderIndex: 0,
      },
      { input: { list1: [], list2: [] }, expectedOutput: [], isVisible: true, orderIndex: 1 },
      { input: { list1: [], list2: [0] }, expectedOutput: [0], isVisible: true, orderIndex: 2 },
      {
        input: { list1: [1], list2: [2] },
        expectedOutput: [1, 2],
        isVisible: false,
        orderIndex: 3,
      },
      {
        input: { list1: [5], list2: [1, 2, 3] },
        expectedOutput: [1, 2, 3, 5],
        isVisible: false,
        orderIndex: 4,
      },
      {
        input: { list1: [1, 3, 5], list2: [2, 4, 6] },
        expectedOutput: [1, 2, 3, 4, 5, 6],
        isVisible: false,
        orderIndex: 5,
      },
      {
        input: { list1: [-1, 0, 1], list2: [-2, 0, 2] },
        expectedOutput: [-2, -1, 0, 0, 1, 2],
        isVisible: false,
        orderIndex: 6,
      },
      {
        input: { list1: [1, 1, 1], list2: [1, 1, 1] },
        expectedOutput: [1, 1, 1, 1, 1, 1],
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, val=0, next=None):\n#         self.val = val\n#         self.next = next\nclass Solution:\n    def mergeTwoLists(self, list1: Optional[ListNode], list2: Optional[ListNode]) -> Optional[ListNode]:\n        pass",
      methodName: "mergeTwoLists",
      parameterNames: ["list1", "list2"],
    },
    hints: [
      {
        hintText:
          "Create a dummy head node and a pointer to build the merged list. At each step, compare the current nodes of both lists and append the smaller one.",
        orderIndex: 0,
      },
    ],
  },
  {
    problem: {
      slug: "linked-list-cycle",
      title: "Linked List Cycle",
      difficulty: "easy",
      category: "Linked List",
      description:
        "Given `head`, the head of a linked list, determine if the linked list has a cycle in it.\n\nThere is a cycle in a linked list if there is some node in the list that can be reached again by continuously following the `next` pointer. Internally, `pos` is used to denote the index of the node that tail's `next` pointer is connected to. Note that `pos` is not passed as a parameter.\n\nReturn `true` if there is a cycle in the linked list. Otherwise, return `false`.",
      constraints: [
        "The number of the nodes in the list is in the range [0, 10^4].",
        "-10^5 <= Node.val <= 10^5",
        "pos is -1 or a valid index in the linked-list.",
      ],
      solution:
        "Use Floyd's cycle detection (tortoise and hare). Move slow pointer one step and fast pointer two steps. If they meet, there is a cycle. If fast reaches null, there is no cycle.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/linked-list-cycle/",
    },
    testCases: [
      {
        input: { head: [3, 2, 0, -4], pos: 1 },
        expectedOutput: true,
        isVisible: true,
        orderIndex: 0,
      },
      { input: { head: [1, 2], pos: 0 }, expectedOutput: true, isVisible: true, orderIndex: 1 },
      { input: { head: [1], pos: -1 }, expectedOutput: false, isVisible: true, orderIndex: 2 },
      { input: { head: [], pos: -1 }, expectedOutput: false, isVisible: false, orderIndex: 3 },
      {
        input: { head: [1, 2, 3, 4, 5], pos: -1 },
        expectedOutput: false,
        isVisible: false,
        orderIndex: 4,
      },
      {
        input: { head: [1, 2, 3, 4, 5], pos: 4 },
        expectedOutput: true,
        isVisible: false,
        orderIndex: 5,
      },
      {
        input: { head: [1, 2, 3, 4, 5], pos: 0 },
        expectedOutput: true,
        isVisible: false,
        orderIndex: 6,
      },
      { input: { head: [1], pos: 0 }, expectedOutput: true, isVisible: false, orderIndex: 7 },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, x):\n#         self.val = x\n#         self.next = None\nclass Solution:\n    def hasCycle(self, head: Optional[ListNode]) -> bool:\n        pass",
      methodName: "hasCycle",
      parameterNames: ["head"],
    },
    hints: [
      {
        hintText:
          "Use two pointers moving at different speeds (slow moves 1 step, fast moves 2 steps). If there is a cycle, the fast pointer will eventually catch up to the slow pointer.",
        orderIndex: 0,
      },
    ],
  },
  {
    problem: {
      slug: "reorder-list",
      title: "Reorder List",
      difficulty: "medium",
      category: "Linked List",
      description:
        "You are given the head of a singly linked-list. The list can be represented as:\n\n`L_0 -> L_1 -> ... -> L_(n-1) -> L_n`\n\nReorder the list to be on the following form:\n\n`L_0 -> L_n -> L_1 -> L_(n-1) -> L_2 -> L_(n-2) -> ...`\n\nYou may not modify the values in the list's nodes. Only nodes themselves may be changed.",
      constraints: [
        "The number of nodes in the list is in the range [1, 5 * 10^4].",
        "1 <= Node.val <= 1000",
      ],
      solution:
        "Three steps: (1) Find the middle using slow/fast pointers. (2) Reverse the second half of the list. (3) Merge the two halves by alternating nodes.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/reorder-list/",
    },
    testCases: [
      {
        input: { head: [1, 2, 3, 4] },
        expectedOutput: [1, 4, 2, 3],
        isVisible: true,
        orderIndex: 0,
      },
      {
        input: { head: [1, 2, 3, 4, 5] },
        expectedOutput: [1, 5, 2, 4, 3],
        isVisible: true,
        orderIndex: 1,
      },
      { input: { head: [1] }, expectedOutput: [1], isVisible: true, orderIndex: 2 },
      { input: { head: [1, 2] }, expectedOutput: [1, 2], isVisible: false, orderIndex: 3 },
      { input: { head: [1, 2, 3] }, expectedOutput: [1, 3, 2], isVisible: false, orderIndex: 4 },
      {
        input: { head: [1, 2, 3, 4, 5, 6] },
        expectedOutput: [1, 6, 2, 5, 3, 4],
        isVisible: false,
        orderIndex: 5,
      },
      {
        input: { head: [1, 2, 3, 4, 5, 6, 7] },
        expectedOutput: [1, 7, 2, 6, 3, 5, 4],
        isVisible: false,
        orderIndex: 6,
      },
      {
        input: { head: [1, 1, 1, 1] },
        expectedOutput: [1, 1, 1, 1],
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, val=0, next=None):\n#         self.val = val\n#         self.next = next\nclass Solution:\n    def reorderList(self, head: Optional[ListNode]) -> None:\n        pass",
      methodName: "reorderList",
      parameterNames: ["head"],
    },
    hints: [
      {
        hintText:
          "The reordered list interleaves nodes from the beginning and end. Think about how you can access nodes from the end efficiently.",
        orderIndex: 0,
      },
      {
        hintText:
          "Split the list into two halves using slow/fast pointers. Reverse the second half, then merge the two halves by alternating nodes from each.",
        orderIndex: 1,
      },
    ],
  },
  {
    problem: {
      slug: "remove-nth-node-from-end-of-list",
      title: "Remove Nth Node From End of List",
      difficulty: "medium",
      category: "Linked List",
      description:
        "Given the `head` of a linked list, remove the `n`th node from the end of the list and return its head.",
      constraints: [
        "The number of nodes in the list is sz.",
        "1 <= sz <= 30",
        "0 <= Node.val <= 100",
        "1 <= n <= sz",
      ],
      solution:
        "Use two pointers separated by n nodes. Advance both until the fast pointer reaches the end. The slow pointer will be just before the node to remove. Use a dummy head to handle edge cases.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/remove-nth-node-from-end-of-list/",
    },
    testCases: [
      {
        input: { head: [1, 2, 3, 4, 5], n: 2 },
        expectedOutput: [1, 2, 3, 5],
        isVisible: true,
        orderIndex: 0,
      },
      { input: { head: [1], n: 1 }, expectedOutput: [], isVisible: true, orderIndex: 1 },
      { input: { head: [1, 2], n: 1 }, expectedOutput: [1], isVisible: true, orderIndex: 2 },
      { input: { head: [1, 2], n: 2 }, expectedOutput: [2], isVisible: false, orderIndex: 3 },
      { input: { head: [1, 2, 3], n: 3 }, expectedOutput: [2, 3], isVisible: false, orderIndex: 4 },
      { input: { head: [1, 2, 3], n: 1 }, expectedOutput: [1, 2], isVisible: false, orderIndex: 5 },
      {
        input: { head: [1, 2, 3, 4, 5], n: 5 },
        expectedOutput: [2, 3, 4, 5],
        isVisible: false,
        orderIndex: 6,
      },
      {
        input: { head: [10, 20, 30, 40], n: 2 },
        expectedOutput: [10, 20, 40],
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, val=0, next=None):\n#         self.val = val\n#         self.next = next\nclass Solution:\n    def removeNthFromEnd(self, head: Optional[ListNode], n: int) -> Optional[ListNode]:\n        pass",
      methodName: "removeNthFromEnd",
      parameterNames: ["head", "n"],
    },
    hints: [
      {
        hintText:
          "If you knew the length of the list, you could find the node to remove easily. Can you find it in one pass instead?",
        orderIndex: 0,
      },
      {
        hintText:
          "Use two pointers. Advance the fast pointer n steps ahead first, then move both pointers until fast reaches the end. The slow pointer will be right before the target node. Use a dummy head to handle removing the first node.",
        orderIndex: 1,
      },
    ],
  },
  {
    problem: {
      slug: "copy-list-with-random-pointer",
      title: "Copy List with Random Pointer",
      difficulty: "medium",
      category: "Linked List",
      description:
        "A linked list of length `n` is given such that each node contains an additional random pointer, which could point to any node in the list, or `null`.\n\nConstruct a deep copy of the list. The deep copy should consist of exactly `n` brand new nodes, where each new node has its value set to the value of its corresponding original node. Both the `next` and `random` pointer of the new nodes should point to new nodes in the copied list such that the pointers in the original list and copied list represent the same list state. None of the pointers in the new list should point to nodes in the original list.\n\nReturn the head of the copied linked list.\n\nThe linked list is represented in the input/output as a list of `n` nodes. Each node is represented as a pair of `[val, random_index]` where `random_index` is the index of the node (range from `0` to `n-1`) that the `random` pointer points to, or `null` if it does not point to any node.",
      constraints: [
        "0 <= n <= 1000",
        "-10^4 <= Node.val <= 10^4",
        "Node.random is null or is pointing to some node in the linked list.",
      ],
      solution:
        "Use a hash map from original nodes to their copies. First pass: create all copy nodes and store the mapping. Second pass: assign next and random pointers using the map.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/copy-list-with-random-pointer/",
    },
    testCases: [
      {
        input: {
          head: [
            [7, null],
            [13, 0],
            [11, 4],
            [10, 2],
            [1, 0],
          ],
        },
        expectedOutput: [
          [7, null],
          [13, 0],
          [11, 4],
          [10, 2],
          [1, 0],
        ],
        isVisible: true,
        orderIndex: 0,
      },
      {
        input: {
          head: [
            [1, 1],
            [2, 1],
          ],
        },
        expectedOutput: [
          [1, 1],
          [2, 1],
        ],
        isVisible: true,
        orderIndex: 1,
      },
      {
        input: {
          head: [
            [3, null],
            [3, 0],
            [3, null],
          ],
        },
        expectedOutput: [
          [3, null],
          [3, 0],
          [3, null],
        ],
        isVisible: true,
        orderIndex: 2,
      },
      { input: { head: [] }, expectedOutput: [], isVisible: false, orderIndex: 3 },
      { input: { head: [[1, 0]] }, expectedOutput: [[1, 0]], isVisible: false, orderIndex: 4 },
      {
        input: { head: [[1, null]] },
        expectedOutput: [[1, null]],
        isVisible: false,
        orderIndex: 5,
      },
      {
        input: {
          head: [
            [1, 1],
            [2, 0],
          ],
        },
        expectedOutput: [
          [1, 1],
          [2, 0],
        ],
        isVisible: false,
        orderIndex: 6,
      },
      {
        input: {
          head: [
            [5, null],
            [4, null],
            [3, null],
            [2, null],
            [1, null],
          ],
        },
        expectedOutput: [
          [5, null],
          [4, null],
          [3, null],
          [2, null],
          [1, null],
        ],
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "\"\"\"\n# Definition for a Node.\nclass Node:\n    def __init__(self, x: int, next: 'Node' = None, random: 'Node' = None):\n        self.val = int(x)\n        self.next = next\n        self.random = random\n\"\"\"\nclass Solution:\n    def copyRandomList(self, head: 'Optional[Node]') -> 'Optional[Node]':\n        pass",
      methodName: "copyRandomList",
      parameterNames: ["head"],
    },
    hints: [
      {
        hintText:
          "You need to create new nodes and correctly wire their next and random pointers. The challenge is mapping original nodes to their copies for the random pointers.",
        orderIndex: 0,
      },
      {
        hintText:
          "Use a hash map from original node to copy node. First pass: create all copy nodes. Second pass: for each original node, set copy.next and copy.random using the map to look up the corresponding copy nodes.",
        orderIndex: 1,
      },
    ],
  },
  {
    problem: {
      slug: "add-two-numbers",
      title: "Add Two Numbers",
      difficulty: "medium",
      category: "Linked List",
      description:
        "You are given two non-empty linked lists representing two non-negative integers. The digits are stored in reverse order, and each of their nodes contains a single digit. Add the two numbers and return the sum as a linked list.\n\nYou may assume the two numbers do not contain any leading zero, except the number 0 itself.",
      constraints: [
        "The number of nodes in each linked list is in the range [1, 100].",
        "0 <= Node.val <= 9",
        "It is guaranteed that the list represents a number that does not have leading zeros.",
      ],
      solution:
        "Traverse both lists simultaneously, adding corresponding digits along with any carry. Create new nodes for each digit of the result. Continue until both lists and the carry are exhausted.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/add-two-numbers/",
    },
    testCases: [
      {
        input: { l1: [2, 4, 3], l2: [5, 6, 4] },
        expectedOutput: [7, 0, 8],
        isVisible: true,
        orderIndex: 0,
      },
      { input: { l1: [0], l2: [0] }, expectedOutput: [0], isVisible: true, orderIndex: 1 },
      {
        input: { l1: [9, 9, 9, 9, 9, 9, 9], l2: [9, 9, 9, 9] },
        expectedOutput: [8, 9, 9, 9, 0, 0, 0, 1],
        isVisible: true,
        orderIndex: 2,
      },
      {
        input: { l1: [1], l2: [9, 9] },
        expectedOutput: [0, 0, 1],
        isVisible: false,
        orderIndex: 3,
      },
      { input: { l1: [5], l2: [5] }, expectedOutput: [0, 1], isVisible: false, orderIndex: 4 },
      {
        input: { l1: [1, 2, 3], l2: [1, 2, 3] },
        expectedOutput: [2, 4, 6],
        isVisible: false,
        orderIndex: 5,
      },
      {
        input: { l1: [0, 0, 1], l2: [0, 0, 1] },
        expectedOutput: [0, 0, 2],
        isVisible: false,
        orderIndex: 6,
      },
      { input: { l1: [9], l2: [1] }, expectedOutput: [0, 1], isVisible: false, orderIndex: 7 },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, val=0, next=None):\n#         self.val = val\n#         self.next = next\nclass Solution:\n    def addTwoNumbers(self, l1: Optional[ListNode], l2: Optional[ListNode]) -> Optional[ListNode]:\n        pass",
      methodName: "addTwoNumbers",
      parameterNames: ["l1", "l2"],
    },
    hints: [
      {
        hintText:
          "Since the digits are stored in reverse order, the head of each list is the ones digit. You can add digits from head to tail, just like manual addition.",
        orderIndex: 0,
      },
      {
        hintText:
          "Traverse both lists simultaneously, maintaining a carry variable. For each position, compute sum = l1.val + l2.val + carry. The new digit is sum % 10 and the new carry is sum // 10.",
        orderIndex: 1,
      },
    ],
  },
  {
    problem: {
      slug: "find-the-duplicate-number",
      title: "Find The Duplicate Number",
      difficulty: "medium",
      category: "Linked List",
      description:
        "Given an array of integers `nums` containing `n + 1` integers where each integer is in the range `[1, n]` inclusive.\n\nThere is only one repeated number in `nums`, return this repeated number.\n\nYou must solve the problem without modifying the array `nums` and using only constant extra space.",
      constraints: [
        "1 <= n <= 10^5",
        "nums.length == n + 1",
        "1 <= nums[i] <= n",
        "There is only one repeated number in nums, but it could be repeated more than once.",
      ],
      solution:
        "Treat the array as a linked list where index i points to nums[i]. Use Floyd's cycle detection to find the cycle entrance, which is the duplicate number.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/find-the-duplicate-number/",
    },
    testCases: [
      { input: { nums: [1, 3, 4, 2, 2] }, expectedOutput: 2, isVisible: true, orderIndex: 0 },
      { input: { nums: [3, 1, 3, 4, 2] }, expectedOutput: 3, isVisible: true, orderIndex: 1 },
      { input: { nums: [3, 3, 3, 3, 3] }, expectedOutput: 3, isVisible: true, orderIndex: 2 },
      { input: { nums: [1, 1] }, expectedOutput: 1, isVisible: false, orderIndex: 3 },
      { input: { nums: [2, 2, 2, 2, 2] }, expectedOutput: 2, isVisible: false, orderIndex: 4 },
      { input: { nums: [1, 4, 4, 2, 4] }, expectedOutput: 4, isVisible: false, orderIndex: 5 },
      { input: { nums: [1, 2, 3, 4, 5, 5] }, expectedOutput: 5, isVisible: false, orderIndex: 6 },
      {
        input: { nums: [2, 5, 9, 6, 9, 3, 8, 9, 7, 1] },
        expectedOutput: 9,
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "class Solution:\n    def findDuplicate(self, nums: List[int]) -> int:\n        pass",
      methodName: "findDuplicate",
      parameterNames: ["nums"],
    },
    hints: [
      {
        hintText:
          "Think of the array as a function f(i) = nums[i]. Since values are in [1, n] and there are n+1 entries, there must be a cycle in the sequence i -> nums[i] -> nums[nums[i]] -> ...",
        orderIndex: 0,
      },
      {
        hintText:
          "Use Floyd's cycle detection (tortoise and hare). The entrance to the cycle is the duplicate number. Phase 1: find intersection point. Phase 2: find cycle entrance.",
        orderIndex: 1,
      },
    ],
  },
  {
    problem: {
      slug: "lru-cache",
      title: "LRU Cache",
      difficulty: "medium",
      category: "Linked List",
      description:
        "Design a data structure that follows the constraints of a Least Recently Used (LRU) cache.\n\nImplement the `LRUCache` class:\n\n- `LRUCache(int capacity)` Initialize the LRU cache with positive size `capacity`.\n- `int get(int key)` Return the value of the `key` if the key exists, otherwise return `-1`.\n- `void put(int key, int value)` Update the value of the `key` if the `key` exists. Otherwise, add the `key-value` pair to the cache. If the number of keys exceeds the `capacity` from this operation, evict the least recently used key.\n\nThe functions `get` and `put` must each run in O(1) average time complexity.",
      constraints: [
        "1 <= capacity <= 3000",
        "0 <= key <= 10^4",
        "0 <= value <= 10^5",
        "At most 2 * 10^5 calls will be made to get and put.",
      ],
      solution:
        "Combine a hash map (key -> node) with a doubly linked list (ordered by recency). Get and put both move the accessed node to the head. When capacity is exceeded, remove the tail node and delete its key from the map.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/lru-cache/",
    },
    testCases: [
      {
        input: {
          operations: ["LRUCache", "put", "put", "get", "put", "get", "put", "get", "get", "get"],
          args: [[2], [1, 1], [2, 2], [1], [3, 3], [2], [4, 4], [1], [3], [4]],
        },
        expectedOutput: [null, null, null, 1, null, -1, null, -1, 3, 4],
        isVisible: true,
        orderIndex: 0,
      },
      {
        input: {
          operations: ["LRUCache", "put", "get", "put", "get", "get"],
          args: [[1], [1, 1], [1], [2, 2], [1], [2]],
        },
        expectedOutput: [null, null, 1, null, -1, 2],
        isVisible: true,
        orderIndex: 1,
      },
      {
        input: {
          operations: ["LRUCache", "put", "put", "get", "get"],
          args: [[2], [1, 10], [2, 20], [1], [2]],
        },
        expectedOutput: [null, null, null, 10, 20],
        isVisible: true,
        orderIndex: 2,
      },
      {
        input: {
          operations: ["LRUCache", "put", "put", "put", "get"],
          args: [[2], [1, 1], [2, 2], [3, 3], [1]],
        },
        expectedOutput: [null, null, null, null, -1],
        isVisible: false,
        orderIndex: 3,
      },
      {
        input: { operations: ["LRUCache", "get"], args: [[1], [1]] },
        expectedOutput: [null, -1],
        isVisible: false,
        orderIndex: 4,
      },
      {
        input: {
          operations: ["LRUCache", "put", "put", "get", "put", "get"],
          args: [[2], [1, 1], [2, 2], [2], [3, 3], [1]],
        },
        expectedOutput: [null, null, null, 2, null, -1],
        isVisible: false,
        orderIndex: 5,
      },
      {
        input: {
          operations: ["LRUCache", "put", "put", "put", "put", "get", "get"],
          args: [[2], [2, 1], [1, 1], [2, 3], [4, 1], [1], [2]],
        },
        expectedOutput: [null, null, null, null, null, -1, 3],
        isVisible: false,
        orderIndex: 6,
      },
      {
        input: {
          operations: ["LRUCache", "put", "get", "put", "get"],
          args: [[1], [1, 42], [1], [1, 99], [1]],
        },
        expectedOutput: [null, null, 42, null, 99],
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "class LRUCache:\n    def __init__(self, capacity: int):\n        pass\n\n    def get(self, key: int) -> int:\n        pass\n\n    def put(self, key: int, value: int) -> None:\n        pass",
      methodName: "LRUCache",
      parameterNames: ["capacity"],
    },
    hints: [
      {
        hintText:
          "You need O(1) lookup by key and O(1) insertion/removal by recency. Think about which data structures provide these properties.",
        orderIndex: 0,
      },
      {
        hintText:
          "Use a hash map for O(1) key lookup and a doubly linked list to maintain access order. The most recently used item goes to the front, and the least recently used item (at the tail) gets evicted when capacity is exceeded.",
        orderIndex: 1,
      },
    ],
  },
  {
    problem: {
      slug: "merge-k-sorted-lists",
      title: "Merge K Sorted Lists",
      difficulty: "hard",
      category: "Linked List",
      description:
        "You are given an array of `k` linked-lists `lists`, each linked-list is sorted in ascending order.\n\nMerge all the linked-lists into one sorted linked-list and return it.",
      constraints: [
        "k == lists.length",
        "0 <= k <= 10^4",
        "0 <= lists[i].length <= 500",
        "-10^4 <= lists[i][j] <= 10^4",
        "lists[i] is sorted in ascending order.",
        "The sum of lists[i].length will not exceed 10^4.",
      ],
      solution:
        "Use a min-heap (priority queue) to efficiently find the smallest element among all list heads. Push the head of each list into the heap. Repeatedly extract the minimum, add it to the result, and push the next node from that list.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/merge-k-sorted-lists/",
    },
    testCases: [
      {
        input: {
          lists: [
            [1, 4, 5],
            [1, 3, 4],
            [2, 6],
          ],
        },
        expectedOutput: [1, 1, 2, 3, 4, 4, 5, 6],
        isVisible: true,
        orderIndex: 0,
      },
      { input: { lists: [] }, expectedOutput: [], isVisible: true, orderIndex: 1 },
      { input: { lists: [[]] }, expectedOutput: [], isVisible: true, orderIndex: 2 },
      { input: { lists: [[1]] }, expectedOutput: [1], isVisible: false, orderIndex: 3 },
      {
        input: {
          lists: [
            [1, 2],
            [3, 4],
            [5, 6],
          ],
        },
        expectedOutput: [1, 2, 3, 4, 5, 6],
        isVisible: false,
        orderIndex: 4,
      },
      {
        input: {
          lists: [
            [-1, 0, 1],
            [-2, 0, 2],
          ],
        },
        expectedOutput: [-2, -1, 0, 0, 1, 2],
        isVisible: false,
        orderIndex: 5,
      },
      {
        input: { lists: [[1], [1], [1]] },
        expectedOutput: [1, 1, 1],
        isVisible: false,
        orderIndex: 6,
      },
      { input: { lists: [[], [1], []] }, expectedOutput: [1], isVisible: false, orderIndex: 7 },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, val=0, next=None):\n#         self.val = val\n#         self.next = next\nclass Solution:\n    def mergeKLists(self, lists: List[Optional[ListNode]]) -> Optional[ListNode]:\n        pass",
      methodName: "mergeKLists",
      parameterNames: ["lists"],
    },
    hints: [
      {
        hintText:
          "You need to repeatedly find the smallest element across k list heads. A brute force comparison each time is O(k). Can you do better?",
        orderIndex: 0,
      },
      {
        hintText:
          "A min-heap (priority queue) lets you extract the minimum in O(log k) time. Push the head of each non-empty list into the heap.",
        orderIndex: 1,
      },
      {
        hintText:
          "Initialize the heap with all list heads. Pop the minimum node, add it to the result. If that node has a next, push it into the heap. Continue until the heap is empty.",
        orderIndex: 2,
      },
    ],
  },
  {
    problem: {
      slug: "reverse-nodes-in-k-group",
      title: "Reverse Nodes in K-Group",
      difficulty: "hard",
      category: "Linked List",
      description:
        "Given the `head` of a linked list, reverse the nodes of the list `k` at a time, and return the modified list.\n\n`k` is a positive integer and is less than or equal to the length of the linked list. If the number of nodes is not a multiple of `k` then left-out nodes, in the end, should remain as it is.\n\nYou may not alter the values in the list's nodes, only nodes themselves may be changed.",
      constraints: [
        "The number of nodes in the list is n.",
        "1 <= k <= n <= 5000",
        "0 <= Node.val <= 1000",
      ],
      solution:
        "Process the list in groups of k. For each group, check if k nodes remain. If so, reverse those k nodes in place, then connect the reversed group to the previous part. Use a dummy head and track group boundaries.",
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: "https://leetcode.com/problems/reverse-nodes-in-k-group/",
    },
    testCases: [
      {
        input: { head: [1, 2, 3, 4, 5], k: 2 },
        expectedOutput: [2, 1, 4, 3, 5],
        isVisible: true,
        orderIndex: 0,
      },
      {
        input: { head: [1, 2, 3, 4, 5], k: 3 },
        expectedOutput: [3, 2, 1, 4, 5],
        isVisible: true,
        orderIndex: 1,
      },
      {
        input: { head: [1, 2, 3, 4, 5], k: 1 },
        expectedOutput: [1, 2, 3, 4, 5],
        isVisible: true,
        orderIndex: 2,
      },
      {
        input: { head: [1, 2, 3, 4, 5], k: 5 },
        expectedOutput: [5, 4, 3, 2, 1],
        isVisible: false,
        orderIndex: 3,
      },
      { input: { head: [1], k: 1 }, expectedOutput: [1], isVisible: false, orderIndex: 4 },
      { input: { head: [1, 2], k: 2 }, expectedOutput: [2, 1], isVisible: false, orderIndex: 5 },
      {
        input: { head: [1, 2, 3, 4], k: 2 },
        expectedOutput: [2, 1, 4, 3],
        isVisible: false,
        orderIndex: 6,
      },
      {
        input: { head: [1, 2, 3, 4, 5, 6], k: 4 },
        expectedOutput: [4, 3, 2, 1, 5, 6],
        isVisible: false,
        orderIndex: 7,
      },
    ],
    boilerplate: {
      language: "python",
      template:
        "# Definition for singly-linked list.\n# class ListNode:\n#     def __init__(self, val=0, next=None):\n#         self.val = val\n#         self.next = next\nclass Solution:\n    def reverseKGroup(self, head: Optional[ListNode], k: int) -> Optional[ListNode]:\n        pass",
      methodName: "reverseKGroup",
      parameterNames: ["head", "k"],
    },
    hints: [
      {
        hintText:
          "Process the list one group of k nodes at a time. Before reversing a group, check if there are at least k nodes remaining.",
        orderIndex: 0,
      },
      {
        hintText:
          "For each group, reverse k nodes in place. Keep track of the node before the group (to connect after reversal) and the node after the group.",
        orderIndex: 1,
      },
      {
        hintText:
          "Use a dummy node before head. For each group: (1) count k nodes ahead, (2) reverse those k nodes, (3) connect the previous group's tail to the new head, (4) the old head becomes the new tail for connecting the next group.",
        orderIndex: 2,
      },
    ],
  },
];

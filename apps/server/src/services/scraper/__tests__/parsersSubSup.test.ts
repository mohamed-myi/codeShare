import { describe, expect, it } from "vitest";
import { extractConstraints, htmlToProblemText } from "../parsers.js";

// AC-L46c: an imported problem writes subscripts as `a_i`.
// AC-XE6: an imported problem keeps powers in its constraints as `10^4`.

function constraintsHtml(items: string[]): string {
  return `<p>Intro.</p><p><strong>Constraints:</strong></p>\n<ul>\n${items
    .map((item) => `\t<li>${item}</li>`)
    .join("\n")}\n</ul>`;
}

describe("htmlToProblemText subscripts (AC-L46c)", () => {
  it("maps <sub> in plain text to an underscore subscript", () => {
    const text = htmlToProblemText(
      "<p>Each meeting starts at start<sub>i</sub> and ends at end<sub>i</sub>.</p>",
    );

    expect(text).toBe("Each meeting starts at start_i and ends at end_i.");
  });

  it("maps <sub> inside a code span and keeps the backticks", () => {
    const text = htmlToProblemText(
      "<p>You are given <code>prerequisites[i] = [a<sub>i</sub>, b<sub>i</sub>]</code> pairs.</p>",
    );

    expect(text).toBe("You are given `prerequisites[i] = [a_i, b_i]` pairs.");
  });

  it("maps <sub> and keeps <sup> as a power in the same description", () => {
    const text = htmlToProblemText(
      "<p>The distance is <code>sqrt((x<sub>1</sub> - x<sub>2</sub>)<sup>2</sup>)</code> for up to 10<sup>4</sup> points.</p>",
    );

    expect(text).toBe("The distance is `sqrt((x_1 - x_2)^2)` for up to 10^4 points.");
  });
});

describe("extractConstraints powers and subscripts (AC-XE6, AC-L46c)", () => {
  it("maps <sup> to ^ in a constraint", () => {
    const constraints = extractConstraints(
      constraintsHtml([
        "<code>1 &lt;= nums.length &lt;= 10<sup>4</sup></code>",
        "<code>-10<sup>9</sup> &lt;= target &lt;= 10<sup>9</sup></code>",
      ]),
    );

    expect(constraints).toEqual(["1 <= nums.length <= 10^4", "-10^9 <= target <= 10^9"]);
  });

  it("maps <sub> to an underscore subscript in a constraint", () => {
    const constraints = extractConstraints(
      constraintsHtml([
        "<code>0 &lt;= a<sub>i</sub>, b<sub>i</sub> &lt; numCourses</code>",
        "<code>from<sub>i</sub> != to<sub>i</sub></code>",
      ]),
    );

    expect(constraints).toEqual(["0 <= a_i, b_i < numCourses", "from_i != to_i"]);
  });

  it("maps <sub> and <sup> together in one constraint", () => {
    const constraints = extractConstraints(
      constraintsHtml([
        "<code>-10<sup>4</sup> &lt;= x<sub>i</sub>, y<sub>i</sub> &lt;= 10<sup>4</sup></code>",
      ]),
    );

    expect(constraints).toEqual(["-10^4 <= x_i, y_i <= 10^4"]);
  });
});

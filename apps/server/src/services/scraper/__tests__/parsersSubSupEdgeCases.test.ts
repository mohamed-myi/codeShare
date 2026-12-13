import { describe, expect, it } from "vitest";
import { extractConstraints, htmlToProblemText, stripConstraintsSection } from "../parsers.js";

describe("parser sub and sup edge cases", () => {
  it("maps multi-character and upper-case <sub> tags", () => {
    expect(htmlToProblemText("<p>Use x<SUB>max</SUB> and y<sub>i+1</sub>.</p>")).toBe(
      "Use x_max and y_i+1.",
    );
  });

  it("maps <sub> and <sup> in a constraint written without a code span", () => {
    const html =
      "<p><strong>Constraints:</strong></p><ul><li>1 &lt;= start<sub>i</sub> &lt;= 10<sup>5</sup></li></ul>";

    expect(extractConstraints(html)).toEqual(["1 <= start_i <= 10^5"]);
  });

  it("keeps the description free of constraints after mapping", () => {
    const html =
      "<p>Pairs a<sub>i</sub>.</p><p><strong>Constraints:</strong></p><ul><li>a<sub>i</sub> &gt; 0</li></ul>";

    expect(htmlToProblemText(stripConstraintsSection(html))).toBe("Pairs a_i.");
  });
});

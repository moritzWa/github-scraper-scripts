import { describe, expect, it } from "vitest";
import { coauthorLogins } from "./coauthors.js";

describe("coauthorLogins", () => {
  it("extracts GitHub logins from noreply co-author trailers", () => {
    const msg = "Fix thing\n\nCo-authored-by: Jane Doe <12345+janedoe@users.noreply.github.com>\nCo-authored-by: Bob <bob-x@users.noreply.github.com>\nCo-authored-by: Other <o@example.com>";
    expect(coauthorLogins(msg)).toEqual(["janedoe", "bob-x"]);
    expect(coauthorLogins("nothing here")).toEqual([]);
  });
});

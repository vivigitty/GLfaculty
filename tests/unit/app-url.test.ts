import { afterEach, describe, expect, it } from "vitest";
import { appUrl } from "../../src/server/env";

afterEach(() => {
  delete process.env.APP_BASE_URL;
});

describe("appUrl (email links)", () => {
  it("builds links on the configured DNS name", () => {
    process.env.APP_BASE_URL = "https://rts.greatlakes.edu.in";
    expect(appUrl("/login")).toBe("https://rts.greatlakes.edu.in/login");
    expect(appUrl("faculty/submissions/abc")).toBe("https://rts.greatlakes.edu.in/faculty/submissions/abc");
  });

  it("ignores trailing slashes and whitespace on the base", () => {
    process.env.APP_BASE_URL = " https://rts.greatlakes.edu.in// ";
    expect(appUrl("/login")).toBe("https://rts.greatlakes.edu.in/login");
  });
});

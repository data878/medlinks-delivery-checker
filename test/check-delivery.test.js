import assert from "node:assert/strict";
import test from "node:test";

import handler, { testable } from "../api/check-delivery.js";

test("normalizes courier tokens without duplicating Token prefix", () => {
  assert.equal(testable.normalizeToken("Token abc123"), "abc123");
  assert.equal(testable.tokenHeader("abc123"), "Token abc123");
  assert.equal(testable.tokenHeader("Token abc123"), "Token abc123");
});

test("extracts TAT from supported response shapes", () => {
  assert.equal(testable.extractTatDays({ data: { tat: 3 } }), 3);
  assert.equal(testable.extractTatDays({ expected_tat: "5" }), 5);
  assert.equal(testable.extractTatDays({ data: {} }), null);
});

test("adds an operating day after the noon IST cutoff", () => {
  process.env.CUTOFF_HOUR_IST = "12";
  process.env.HOLIDAY_DATES = "";
  const beforeCutoff = new Date("2026-09-16T05:30:00.000Z"); // 11:00 IST
  const afterCutoff = new Date("2026-09-16T07:30:00.000Z"); // 13:00 IST

  assert.equal(
    testable.calculateDeliveryDate(2, beforeCutoff).toISOString().slice(0, 10),
    "2026-09-18"
  );
  assert.equal(
    testable.calculateDeliveryDate(2, afterCutoff).toISOString().slice(0, 10),
    "2026-09-19"
  );
});

test("skips Sundays and configured holidays", () => {
  process.env.CUTOFF_HOUR_IST = "12";
  process.env.HOLIDAY_DATES = "2026-10-02";
  const thursdayMorning = new Date("2026-10-01T04:00:00.000Z");

  assert.equal(
    testable
      .calculateDeliveryDate(2, thursdayMorning)
      .toISOString()
      .slice(0, 10),
    "2026-10-05"
  );
});

test("extracts a customer-friendly location from Delhivery postal data", () => {
  assert.deepEqual(
    testable.extractLocation({
      city: "New Delhi",
      district: "Central Delhi",
      state_code: "DL",
    }),
    { city: "New Delhi", district: "Central Delhi", state: "DL" }
  );

  assert.deepEqual(
    testable.extractLocation({ district: "Gurugram", state: "Haryana" }),
    { city: "Gurugram", district: "Gurugram", state: "Haryana" }
  );

  assert.deepEqual(testable.extractLocation(null), {
    city: null,
    district: null,
    state: null,
  });
});

test("keeps Shadowfax coverage separate from Delhivery's transit time", async (t) => {
  const keys = ["ALLOWED_ORIGINS", "SHADOWFAX_API_TOKEN", "DELHIVERY_API_TOKEN"];
  const previous = keys.map((key) => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  process.env.ALLOWED_ORIGINS = "https://shopmedlinks.com";
  process.env.SHADOWFAX_API_TOKEN = "test";
  process.env.DELHIVERY_API_TOKEN = "test";

  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.pathname.includes("serviceability")) {
      const records = url.searchParams.get("pincodes") === "493118"
        ? [{ code: 493118, services: ["Regular"] }]
        : [];
      return Response.json(records);
    }
    if (url.pathname.includes("expected_tat")) return Response.json({ tat: 3 });
    return Response.json({ delivery_codes: [{ postal_code: { pre_paid: "Y" } }] });
  });

  for (const [pincode, carrier, tatDays] of [
    ["493118", "Shadowfax", null],
    ["493119", "Delhivery", 3],
  ]) {
    const headers = new Map();
    const response = {
      setHeader: headers.set.bind(headers),
      status(code) {
        assert.equal(code, 200);
        return this;
      },
      json: (payload) => payload,
    };
    const result = await handler({
      method: "GET",
      headers: { origin: "https://www.shopmedlinks.com" },
      query: { pincode },
    }, response);

    assert.equal(headers.get("Access-Control-Allow-Origin"), "https://www.shopmedlinks.com");
    assert.equal(result.primaryCarrier, carrier);
    assert.equal(result.tatDays, tatDays);
    assert.equal(result.useLocalEstimate, tatDays === null);
    assert.equal(Boolean(result.deliveryDateFormatted), tatDays !== null);
  }
});

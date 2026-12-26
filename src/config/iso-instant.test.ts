import { describe, expect, it } from "bun:test";

import { isIsoInstant } from "./iso-instant";

const pad = (value: number) => String(value).padStart(2, "0");

describe("isIsoInstant", () => {
  const cases: { name: string; input: unknown; expected: boolean }[] = [
    { name: "a UTC instant", input: "2027-01-31T18:00:00Z", expected: true },
    { name: "an instant with milliseconds", input: "2027-01-31T18:00:00.123Z", expected: true },
    { name: "an instant with a positive offset", input: "2027-01-31T18:00:00+05:30", expected: true },
    { name: "an instant with a negative offset", input: "2027-01-31T18:00:00-08:00", expected: true },
    { name: "the last second of a day", input: "2027-12-31T23:59:59Z", expected: true },
    { name: "29 February of a year divisible by 400", input: "2000-02-29T00:00:00Z", expected: true },
    { name: "29 February of a century not divisible by 400", input: "2100-02-29T00:00:00Z", expected: false },
    { name: "an instant with no zone", input: "2027-01-31T18:00:00", expected: false },
    { name: "a date with no time", input: "2027-01-31", expected: false },
    { name: "a time with no seconds", input: "2027-01-31T18:00Z", expected: false },
    { name: "a space in place of the T", input: "2027-01-31 18:00:00Z", expected: false },
    { name: "a space around the instant", input: " 2027-01-31T18:00:00Z ", expected: false },
    { name: "text after the instant", input: "2027-01-31T18:00:00Z\n", expected: false },
    { name: "month 0", input: "2027-00-10T18:00:00Z", expected: false },
    { name: "month 13", input: "2027-13-10T18:00:00Z", expected: false },
    { name: "hour 24", input: "2027-01-31T24:00:00Z", expected: false },
    { name: "minute 60", input: "2027-01-31T18:60:00Z", expected: false },
    { name: "second 60", input: "2027-01-31T18:00:60Z", expected: false },
    { name: "an offset hour of 24", input: "2027-01-31T18:00:00+24:00", expected: false },
    { name: "an offset minute of 60", input: "2027-01-31T18:00:00+01:60", expected: false },
    { name: "a word", input: "on", expected: false },
    { name: "an empty string", input: "", expected: false },
    { name: "epoch milliseconds", input: 1_801_418_400_000, expected: false },
    { name: "a Date", input: new Date("2027-01-31T18:00:00Z"), expected: false },
    { name: "undefined", input: undefined, expected: false },
    { name: "null", input: null, expected: false },
  ];

  it.each(cases)("answers $expected for $name", ({ input, expected }) => {
    expect(isIsoInstant(input)).toBe(expected);
  });

  it.each([{ year: 2027 }, { year: 2028 }])("accepts exactly the days $year's calendar holds", ({ year }) => {
    const candidates = Array.from({ length: 12 }, (_, month) => Array.from({ length: 33 }, (_unused, day) => ({ month: month + 1, day }))).flat();
    const accepted = candidates.filter(({ month, day }) => isIsoInstant(`${year}-${pad(month)}-${pad(day)}T00:00:00Z`));
    const onCalendar = candidates.filter(({ month, day }) => {
      const date = new Date(Date.UTC(year, month - 1, day));
      return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    });
    expect(accepted).toEqual(onCalendar);
  });
});

// This file checks public-address classification and DNS-rebinding defenses.
import { describe, expect, it } from "vitest";
import {
  isPublicEndpointAddress,
  resolveEndpointTarget,
} from "../src/services/endpointSecurity";

// Rejects private, loopback, link-local, metadata, mapped, and reserved addresses.
function checkNonPublicAddressRanges(): void {
  for (const address of [
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.20.1.1",
    "192.168.1.1",
    "224.0.0.1",
    "::",
    "::1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
    "::ffff:7f00:1",
    "2001:db8::1",
  ]) {
    expect(isPublicEndpointAddress(address), address).toBe(false);
  }

  expect(isPublicEndpointAddress("8.8.8.8")).toBe(true);
  expect(isPublicEndpointAddress("2606:4700:4700::1111")).toBe(true);
}

// Rejects a hostname if any DNS answer points to a non-public address.
async function checkMixedDnsAnswersAreRejected(): Promise<void> {
  await expect(
    resolveEndpointTarget(
      "https://receiver.example/hook",
      { nodeEnv: "production", allowLocalEndpoints: false },
      async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.7", family: 4 },
      ],
    ),
  ).rejects.toThrow("private, reserved, or non-public");
}

// Allows loopback only in development when the explicit local endpoint flag is enabled.
async function checkLocalEndpointOptIn(): Promise<void> {
  const resolveLoopback = async () => [{ address: "127.0.0.1", family: 4 }];

  await expect(
    resolveEndpointTarget(
      "http://receiver.local/hook",
      { nodeEnv: "development", allowLocalEndpoints: false },
      resolveLoopback,
    ),
  ).rejects.toThrow("private, reserved, or non-public");

  await expect(
    resolveEndpointTarget(
      "http://receiver.local/hook",
      { nodeEnv: "production", allowLocalEndpoints: true },
      resolveLoopback,
    ),
  ).rejects.toThrow("private, reserved, or non-public");

  await expect(
    resolveEndpointTarget(
      "http://receiver.local/hook",
      { nodeEnv: "development", allowLocalEndpoints: true },
      resolveLoopback,
    ),
  ).resolves.toMatchObject({ address: "127.0.0.1", family: 4 });
}

// Confirms DNS validation returns a target IP for the caller to pin to its socket.
async function checkPublicDnsResultIsPinned(): Promise<void> {
  const target = await resolveEndpointTarget(
    "https://receiver.example/hook",
    { nodeEnv: "production", allowLocalEndpoints: false },
    async () => [{ address: "93.184.216.34", family: 4 }],
  );

  expect(target).toMatchObject({
    hostname: "receiver.example",
    address: "93.184.216.34",
    family: 4,
  });
}

// Runs unit checks for the address policy and checked DNS target.
describe("endpoint network security", () => {
  it("rejects reserved and private address ranges", checkNonPublicAddressRanges);
  it("rejects hostnames with mixed public and private DNS answers", checkMixedDnsAnswersAreRejected);
  it("requires the development-only local endpoint flag", checkLocalEndpointOptIn);
  it("returns the checked public address for socket pinning", checkPublicDnsResultIsPinned);
});

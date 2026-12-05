// This file rejects unsafe webhook addresses and pins an approved DNS result.
import { type LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { config } from "../config";

const publicIpv4Addresses = new BlockList();
const nonPublicIpv6Addresses = new BlockList();

for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  publicIpv4Addresses.addSubnet(network, prefix, "ipv4");
}

nonPublicIpv6Addresses.addSubnet("2001::", 23, "ipv6");
nonPublicIpv6Addresses.addSubnet("2001:db8::", 32, "ipv6");
nonPublicIpv6Addresses.addSubnet("2002::", 16, "ipv6");
nonPublicIpv6Addresses.addSubnet("::ffff:0:0", 96, "ipv6");

const globalIpv6Addresses = new BlockList();
globalIpv6Addresses.addSubnet("2000::", 3, "ipv6");

const loopbackIpv4Addresses = new BlockList();
loopbackIpv4Addresses.addSubnet("127.0.0.0", 8, "ipv4");

const loopbackIpv6Addresses = new BlockList();
loopbackIpv6Addresses.addAddress("::1", "ipv6");

export interface PinnedEndpointTarget {
  url: URL;
  hostname: string;
  address: string;
  family: 4 | 6;
}

// Allows demo projects to deliver only to their local built-in receiver route.
export function isDemoReceiverEndpointUrl(endpointUrl: string, endpointId: string): boolean {
  try {
    const url = new URL(endpointUrl);
    const expectedPath = new RegExp(
      `^/demo/receiver/${endpointId}/(success|fail|slow)$`,
    );
    const effectivePort = Number(url.port || (url.protocol === "https:" ? 443 : 80));

    return (
      url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      effectivePort === config.PORT &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.search.length === 0 &&
      url.hash.length === 0 &&
      expectedPath.test(url.pathname)
    );
  } catch {
    return false;
  }
}

interface EndpointSecurityOptions {
  nodeEnv: string;
  allowLocalEndpoints: boolean;
}

// Checks whether an address is a loopback address permitted for local development.
function isLoopbackAddress(address: string, family: 4 | 6): boolean {
  return family === 4
    ? loopbackIpv4Addresses.check(address, "ipv4")
    : loopbackIpv6Addresses.check(address, "ipv6");
}

// Allows globally routed addresses and rejects private, reserved, mapped, or special ranges.
export function isPublicEndpointAddress(address: string): boolean {
  const family = isIP(address);

  if (family === 4) {
    return !publicIpv4Addresses.check(address, "ipv4");
  }

  if (family !== 6 || !globalIpv6Addresses.check(address, "ipv6")) {
    return false;
  }

  return !nonPublicIpv6Addresses.check(address, "ipv6");
}

// Resolves every DNS answer and approves only public IPs or explicitly enabled loopback.
export async function resolveEndpointTarget(
  endpointUrl: string,
  options: EndpointSecurityOptions = {
    nodeEnv: config.NODE_ENV,
    allowLocalEndpoints: config.ALLOW_LOCAL_ENDPOINTS,
  },
  resolveHost: (hostname: string) => Promise<LookupAddress[]> = async (hostname) =>
    lookup(hostname, { all: true, verbatim: true }),
): Promise<PinnedEndpointTarget> {
  let url: URL;

  try {
    url = new URL(endpointUrl);
  } catch {
    throw new Error("Endpoint URL is invalid");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addressFamily = isIP(hostname);
  let addresses: LookupAddress[];

  try {
    addresses = addressFamily === 4 || addressFamily === 6
      ? [{ address: hostname, family: addressFamily }]
      : await resolveHost(hostname);
  } catch {
    throw new Error("Endpoint hostname could not be resolved");
  }

  if (addresses.length === 0) {
    throw new Error("Endpoint hostname has no addresses");
  }

  const localAllowed =
    options.nodeEnv === "development" && options.allowLocalEndpoints;
  const allLoopback = addresses.every(
    (address) =>
      (address.family === 4 || address.family === 6) &&
      isLoopbackAddress(address.address, address.family),
  );
  const allAddressesAllowed = addresses.every(
    (address) =>
      (address.family === 4 || address.family === 6) &&
      isPublicEndpointAddress(address.address),
  );

  if (!(localAllowed && allLoopback) && !allAddressesAllowed) {
    throw new Error("Endpoint resolves to a private, reserved, or non-public address");
  }

  const selectedAddress = addresses[0];

  if (
    !selectedAddress ||
    (selectedAddress.family !== 4 && selectedAddress.family !== 6)
  ) {
    throw new Error("Endpoint has no usable address");
  }

  return {
    url,
    hostname,
    address: selectedAddress.address,
    family: selectedAddress.family,
  };
}

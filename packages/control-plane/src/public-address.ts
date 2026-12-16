import { BlockList, isIP } from "node:net";

const NON_PUBLIC_IPV4 = new BlockList();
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
  ["255.255.255.255", 32]
] as const) {
  NON_PUBLIC_IPV4.addSubnet(network, prefix, "ipv4");
}

const GLOBAL_UNICAST_IPV6 = new BlockList();
GLOBAL_UNICAST_IPV6.addSubnet("2000::", 3, "ipv6");

const NON_PUBLIC_IPV6 = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20]
] as const) {
  NON_PUBLIC_IPV6.addSubnet(network, prefix, "ipv6");
}

/**
 * Tells whether an IP address is reachable on the public internet. Anything else is refused:
 * private, loopback, link-local, carrier-grade NAT, documentation, multicast, and reserved ranges,
 * every IPv6 address outside global unicast (including all IPv4-mapped and NAT64 prefixes),
 * scoped addresses, and text that is not an IP address.
 */
export function isPublicIpAddress(address: string): boolean {
  const version = address.includes("%") ? 0 : isIP(address);
  if (version === 4) {
    return !NON_PUBLIC_IPV4.check(address, "ipv4");
  }
  return (
    version === 6 &&
    GLOBAL_UNICAST_IPV6.check(address, "ipv6") &&
    !NON_PUBLIC_IPV6.check(address, "ipv6")
  );
}

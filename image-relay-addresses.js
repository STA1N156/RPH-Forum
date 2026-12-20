// 图片中转不去连的地址：内网、本机、链路本地、运营商共享、保留和文档用的地址段。
// Node 的 BlockList 查 IPv4 地址时也会对照 IPv6 规则里的 IPv4 映射形式（::ffff:a.b.c.d），反过来也一样。
// 所以这里不能拦 ::ffff:0:0/96（那会把所有 IPv4 都当成内网），映射形式的地址由下面的 IPv4 规则管住。
const net = require('net');

const blocked = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
    ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]
    .forEach(([address, prefix]) => blocked.addSubnet(address, prefix, 'ipv4'));
[['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]
    .forEach(([address, prefix]) => blocked.addSubnet(address, prefix, 'ipv6'));

function isBlockedRelayAddress(address, family) {
    const type = family === 6 || family === 'IPv6' || net.isIPv6(address) ? 'ipv6' : 'ipv4';
    return blocked.check(address, type);
}

module.exports = { isBlockedRelayAddress };

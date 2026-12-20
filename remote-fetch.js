// 替作品去取外链封面这类外部资源时用：只连公网地址。
// - 域名解析出的每个地址都要过内网名单（0.0.0.0、本机、内网、运营商共享段、元数据地址等），有一个不行就整个不取；
// - 连接时只用刚检查过的地址，防止检查之后对方再改域名解析；
// - 跳转不自动跟，每一跳都重新检查，最多跟几次；
// - 内容有大小上限，超时可重试。取回的内容由调用方再交给图片库重新编码，不会原样交给请求的人。
const http = require('http');
const https = require('https');
const dns = require('dns').promises;
const net = require('net');
const { isBlockedRelayAddress } = require('./image-relay-addresses');

class RemoteFetchError extends Error {
    constructor(message, { status = 0, retryable = false, blocked = false } = {}) {
        super(message);
        this.status = status;
        this.retryable = retryable;
        this.blocked = blocked;
    }
}

const defaultResolve = hostname => dns.lookup(hostname, { all: true, verbatim: true });

async function publicAddressFor(hostname, { resolve, isBlocked }) {
    const literal = hostname.replace(/^\[|\]$/g, '');
    const family = net.isIP(literal);
    let addresses;
    try {
        addresses = family ? [{ address: literal, family }] : await resolve(literal);
    } catch {
        throw new RemoteFetchError('图片地址的域名解析不到');
    }
    if (!addresses || !addresses.length) throw new RemoteFetchError('图片地址的域名解析不到');
    if (addresses.some(({ address, family: addressFamily }) => isBlocked(address, addressFamily))) {
        throw new RemoteFetchError('不允许访问内网图片地址', { blocked: true });
    }
    return addresses[0];
}

function requestOnce(target, address, { headers, timeoutMs, maxBytes }) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(deadline);
            fn(value);
        };
        const client = target.protocol === 'https:' ? https : http;
        // 只连检查过的地址；证书仍按原域名校验。
        const lookup = (hostname, options, callback) => options && options.all
            ? callback(null, [{ address: address.address, family: address.family }])
            : callback(null, address.address, address.family);
        const request = client.get(target, { headers, lookup, timeout: timeoutMs }, response => {
            const status = response.statusCode || 0;
            if (status >= 300 && status < 400 && response.headers.location) {
                response.resume();
                return finish(resolve, { redirect: response.headers.location });
            }
            if (status < 200 || status >= 300) {
                response.resume();
                return finish(reject, new RemoteFetchError(`远程图片请求失败: ${status}`, { status, retryable: status >= 500 }));
            }
            const declared = Number(response.headers['content-length'] || 0);
            if (declared > maxBytes) {
                response.destroy();
                return finish(reject, new RemoteFetchError('远程图片体积过大'));
            }
            const chunks = [];
            let size = 0;
            response.on('data', chunk => {
                size += chunk.length;
                if (size > maxBytes) {
                    response.destroy();
                    return finish(reject, new RemoteFetchError('远程图片体积过大'));
                }
                chunks.push(chunk);
            });
            response.on('end', () => finish(resolve, { status, headers: response.headers, buffer: Buffer.concat(chunks) }));
            response.on('error', error => finish(reject, new RemoteFetchError(error.message, { retryable: true })));
        });
        const deadline = setTimeout(() => {
            request.destroy();
            finish(reject, new RemoteFetchError('远程图片请求超时', { retryable: true }));
        }, timeoutMs);
        request.on('timeout', () => {
            request.destroy();
            finish(reject, new RemoteFetchError('远程图片请求超时', { retryable: true }));
        });
        request.on('error', error => finish(reject, error instanceof RemoteFetchError ? error : new RemoteFetchError(error.message, { retryable: true })));
    });
}

async function fetchPublicResource(url, options = {}) {
    const {
        headers = {},
        timeoutMs = 5000,
        maxBytes = 20 * 1024 * 1024,
        maxRedirects = 3,
        resolve = defaultResolve,
        isBlocked = isBlockedRelayAddress
    } = options;
    let target;
    try {
        target = new URL(url);
    } catch {
        throw new RemoteFetchError('图片地址无效');
    }
    for (let hop = 0; ; hop++) {
        if (!['http:', 'https:'].includes(target.protocol)) throw new RemoteFetchError('不支持的远程图片协议');
        if (target.username || target.password) throw new RemoteFetchError('图片地址不能带账号密码');
        const address = await publicAddressFor(target.hostname, { resolve, isBlocked });
        const result = await requestOnce(target, address, {
            headers: { 'Accept-Encoding': 'identity', ...headers },
            timeoutMs,
            maxBytes
        });
        if (!result.redirect) return result;
        if (hop >= maxRedirects) throw new RemoteFetchError('图片地址跳转次数太多');
        try {
            target = new URL(result.redirect, target);
        } catch {
            throw new RemoteFetchError('图片地址跳转到了无效地址');
        }
    }
}

module.exports = { fetchPublicResource, RemoteFetchError };

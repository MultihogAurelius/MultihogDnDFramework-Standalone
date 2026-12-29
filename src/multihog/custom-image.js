import { randomUUID } from 'node:crypto';
import fetch from 'node-fetch';
import { getUntrustedRequestAgent } from '../private-request-filter.js';
import { SECRET_KEYS } from '../secret-keys.js';
import { POLLINATIONS_IMAGE_MAX_BYTES as limit } from './image-service.js';

function imageUrl(value) {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
        throw new Error('Invalid image URL.');
    }
    return url;
}

export function customImageEndpoint(sd) {
    const url = imageUrl(sd.custom_image_url);
    if (url.search || !String(sd.custom_image_model || '').trim()) throw new Error('Check the base URL and model ID.');
    url.pathname = url.pathname.replace(/\/+$/, '') + '/images/generations';
    return url;
}

function imageFormat(bytes) {
    if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
    if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg';
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
    if (bytes.toString('ascii', 0, 4) === 'GIF8') return 'gif';
    throw new Error('Unsupported image data.');
}

export async function requestCustomImage({ sd, prompt, width, height, directories, readSecret, signal, requestId = randomUUID(), timeoutMs = 600000 }) {
    const endpoint = customImageEndpoint(sd);
    const size = sd.custom_image_size || `${width}x${height}`;
    if (!/^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(size) || !prompt?.trim() || prompt.length > 20000) {
        throw new Error('Check the prompt and image dimensions.');
    }
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': requestId };
    if (sd.custom_image_auth) {
        const key = readSecret(directories, SECRET_KEYS.CUSTOM_IMAGE);
        if (!key) throw new Error('Set the custom image API key.');
        headers.Authorization = 'Bearer ' + key;
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    const options = { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' };
    const result = await fetch(endpoint, {
        ...options, method: 'POST', headers, size: limit * 1.5,
        body: JSON.stringify({ model: sd.custom_image_model, prompt, size, n: 1 }),
    });
    if (!result.ok) {
        result.body.destroy();
        throw new Error(`Image provider returned HTTP ${result.status}.`);
    }
    const item = (await result.json())?.data?.[0];
    let bytes;
    if (item?.b64_json) {
        bytes = Buffer.from(item.b64_json.replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64');
    } else {
        const url = imageUrl(item?.url);
        const remote = url.origin !== endpoint.origin;
        if (remote && url.protocol !== 'https:') throw new Error('Insecure image download.');
        const download = await fetch(url, { ...options, size: limit, agent: remote ? getUntrustedRequestAgent() : undefined });
        if (!download.ok) {
            download.body.destroy();
            throw new Error('Image download failed.');
        }
        bytes = Buffer.from(await download.arrayBuffer());
    }
    if (bytes.length > limit) throw new Error('Image exceeds 16 MB.');
    return { format: imageFormat(bytes), data: bytes.toString('base64') };
}

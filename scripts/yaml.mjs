function flow(text) {
    let at = 0;
    const skip = () => {
        while (/\s/.test(text[at] ?? '')) at++;
    };
    const scalar = ends => {
        const quote = text[at];
        if (quote === "'" || quote === '"') {
            const end = text.indexOf(quote, at + 1), found = text.slice(at + 1, end);
            at = end + 1;
            return found;
        }
        const start = at;
        while (at < text.length && !ends.test(text.slice(at, at + 2))) at++;
        return text.slice(start, at).trim();
    };
    const value = () => {
        skip();
        if (text[at] !== '{' && text[at] !== '[') return scalar(/^[,\]}]/);
        const close = text[at] === '{' ? '}' : ']', found = close === '}' ? {} : [];
        at++;
        for (skip(); text[at] !== close; skip()) {
            if (close === ']') {
                found.push(value());
            } else {
                const key = scalar(/^:(\s|$)/);
                at++;
                found[key] = value();
            }
            skip();
            if (text[at] === ',') at++;
        }
        at++;
        return found;
    };
    return value();
}

export function parse(text) {
    const lines = text.split('\n').filter(line => line.trim() && !/^(%|--- )/.test(line)).map(line => {
        const body = line.trimStart();
        return {indent: line.length - body.length, body: body.trimEnd()};
    });
    let at = 0;

    const scalar = (body, indent) => {
        while (lines[at]?.indent > indent) body += ` ${lines[at++].body}`;
        const quoted = body.match(/^'(.*)'$/) ?? body.match(/^"(.*)"$/);
        if (quoted) return body[0] === "'" ? quoted[1].replaceAll("''", "'") : JSON.parse(body);
        return /^[{[]/.test(body) ? flow(body) : body;
    };

    const block = indent => lines[at].body.startsWith('-') && /^-( |$)/.test(lines[at].body) ? list(indent) : map(indent);

    const list = indent => {
        const found = [];
        while (lines[at]?.indent === indent && /^-( |$)/.test(lines[at].body)) {
            const line = lines[at], rest = line.body.slice(2);
            if (/^[{['"]/.test(rest) && !/^(''|""):/.test(rest) || !/^[^\s].*?:( |$)/.test(rest)) {
                at++;
                found.push(scalar(rest, indent));
            } else {
                Object.assign(line, {indent: indent + 2, body: rest});
                found.push(map(indent + 2));
            }
        }
        return found;
    };

    const map = indent => {
        const found = {};
        while (lines[at]?.indent === indent && !/^- /.test(lines[at].body)) {
            const [, name, rest] = lines[at++].body.match(/^(.*?):(?: (.*))?$/), key = name.replace(/^(['"])(.*)\1$/, '$2'), next = lines[at];
            if (rest) found[key] = scalar(rest, indent);
            else if (next && (next.indent > indent || next.indent === indent && /^-( |$)/.test(next.body))) found[key] = block(next.indent);
            else found[key] = '';
        }
        return found;
    };
    return map(0);
}

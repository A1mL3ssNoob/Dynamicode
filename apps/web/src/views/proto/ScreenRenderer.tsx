import React from 'react';
import type {
  DesignTokens,
  ProtoNode,
  ProtoPage,
  ProtoPropChange,
  WorkspaceSnapshot,
} from '@dynamic/protocol';
import { Icon } from '../../components/Icons';
import { getTokensForProject } from './protoState';

export interface ComponentTreeEntry {
  depth: number;
  name: string;
  key: string;
  tag?: 'add' | 'mod' | 'del';
  target?: string;
  label?: string;
  props?: ProtoPropChange[];
}

const NODE_DISPLAY_NAME: Record<string, string> = {
  nav: 'NavBar',
  h: 'Heading',
  sub: 'Subtitle',
  notice: 'NoticeBanner',
  title: 'Title',
  text: 'Text',
  field: 'TextField',
  check: 'Checkbox',
  btn: 'Button',
  or: 'Divider',
  sso: 'SocialLogin',
  search: 'SearchBar',
  img: 'Banner',
  grid: 'CategoryGrid',
  sec: 'SectionHeader',
  cards: 'ProductCards',
  chips: 'ChipGroup',
  row: 'ListRow',
  seg: 'SegmentedControl',
  order: 'OrderCard',
  steps: 'Steps',
  price: 'PriceSummary',
  avatar: 'Avatar',
  addr: 'AddressCard',
  upload: 'Uploader',
  tabbar: 'TabBar',
  wtitle: 'PageHeader',
  wbtn: 'Button',
  wfilters: 'FilterBar',
  wstats: 'StatCards',
  wtable: 'DataTable',
  wchart: 'Chart',
  wsearch: 'SearchInput',
};

export function buildComponentTree(page: ProtoPage): ComponentTreeEntry[] {
  const rootName =
    page.id.replace(/(^|-)(\w)/g, (_, __, ch: string) => ch.toUpperCase()) + 'Screen';
  const out: ComponentTreeEntry[] = [{ depth: 0, name: rootName, key: 'root' }];

  page.blocks.forEach((node, i) => {
    const compName = NODE_DISPLAY_NAME[node.type];
    if (!compName) return;
    const o = node.opts ?? {};
    out.push({
      depth: 1,
      name: compName,
      key: `${node.type}-${i}`,
      tag: o.tag,
      target: o.t,
      label: typeof node.arg === 'string' ? node.arg : '',
      props: o.props,
    });
    if (o.right) {
      const rightName = NODE_DISPLAY_NAME[o.right.type];
      if (rightName) {
        const ro = o.right.opts ?? {};
        out.push({
          depth: 2,
          name: rightName,
          key: `r-${i}`,
          tag: ro.tag,
          target: ro.t,
          label: typeof o.right.arg === 'string' ? o.right.arg : '',
          props: ro.props,
        });
      }
    }
  });

  return out;
}

interface BlockProps {
  node: ProtoNode;
  marks: boolean;
  kind: 'issue' | 'change';
  hotTarget: string | null;
  onHoverTarget?: (t: string | null) => void;
}

const RenderBlock: React.FC<BlockProps> = ({
  node,
  marks,
  kind,
  hotTarget,
  onHoverTarget,
}) => {
  const { type, arg } = node;
  const o = node.opts ?? {};
  const target = o.t;
  const isHot = Boolean(target && hotTarget === target);
  const hlCls = target ? ` hl${isHot ? ' hot' : ''}` : '';
  const goneCls = o.gone ? ' gone' : '';

  const hoverProps = target
    ? {
        onMouseEnter: () => onHoverTarget?.(target),
        onMouseLeave: () => onHoverTarget?.(null),
      }
    : {};

  const marker =
    marks && o.m ? (
      <span
        className={`mark ${kind === 'issue' ? 'bad' : ''} ${o.gone ? 'left' : ''} ${
          isHot ? 'hot' : ''
        }`.trim()}
        onMouseEnter={() => target && onHoverTarget?.(target)}
        onMouseLeave={() => target && onHoverTarget?.(null)}
      >
        {o.m}
      </span>
    ) : null;

  switch (type) {
    case 'nav':
      return (
        <div className={`p-nav${goneCls}${hlCls}`} {...hoverProps}>
          <span className="p-nav-title">{String(arg ?? '')}</span>
          <span className="p-nav-dot" />
          {marker}
        </div>
      );

    case 'h':
      return (
        <div className={`p-h${goneCls}${hlCls}`} {...hoverProps}>
          {String(arg ?? '')}
          {marker}
        </div>
      );

    case 'sub':
      return (
        <div className={`p-sub${goneCls}${hlCls}`} {...hoverProps}>
          {String(arg ?? '')}
          {marker}
        </div>
      );

    case 'notice':
      return (
        <div className={`p-notice${goneCls}${hlCls}`} {...hoverProps}>
          <span className="p-notice-dot" />
          <span className="p-notice-text">{String(arg ?? '')}</span>
          {marker}
        </div>
      );

    case 'title':
      return (
        <div className={`p-title${goneCls}${hlCls}`} {...hoverProps}>
          {String(arg ?? '')}
          {marker}
        </div>
      );

    case 'text':
      return <div className="p-text">{String(arg ?? '')}</div>;

    case 'field':
      return (
        <div className={`p-field${goneCls}${hlCls}`} {...hoverProps}>
          {o.gone ? <s>{String(arg ?? '')}</s> : String(arg ?? '')}
          {o.link && <span className="p-link">{o.link}</span>}
          {o.select && <span className="p-chev">›</span>}
          {marker}
        </div>
      );

    case 'check':
      return (
        <div className={`p-check${goneCls}${hlCls}`} {...hoverProps}>
          <i />
          {o.gone ? <s>{String(arg ?? '')}</s> : String(arg ?? '')}
          {marker}
        </div>
      );

    case 'btn':
      return (
        <div
          className={`p-btn ${o.style || 'primary'}${hlCls}`}
          style={o.radius ? { borderRadius: `${o.radius}px` } : undefined}
          {...hoverProps}
        >
          {String(arg ?? '')}
          {marker}
        </div>
      );

    case 'push':
      return <div className="p-push" />;

    case 'or':
      return <div className="p-or">{String(arg ?? '')}</div>;

    case 'sso': {
      const providers = Array.isArray(arg) ? (arg as string[]) : [];
      return (
        <div className={`p-sso${hlCls}`} {...hoverProps}>
          {providers.map((p, idx) => (
            <span key={idx}>{p}</span>
          ))}
          {marker}
        </div>
      );
    }

    case 'search':
      return (
        <div className={`p-search ${o.on ? 'on' : ''}`}>
          <Icon name="search" size="xs" />
          {String(arg ?? '')}
        </div>
      );

    case 'img':
      return <div className="p-img" style={{ height: Number(arg ?? 100) }} />;

    case 'grid': {
      const count = Number(arg ?? 8);
      return (
        <div className="p-grid">
          {Array.from({ length: count }, (_, idx) => (
            <span key={idx}>
              <i />
              <b />
            </span>
          ))}
        </div>
      );
    }

    case 'sec':
      return <div className="p-sec">{String(arg ?? '')}</div>;

    case 'cards': {
      const count = Number(arg ?? 2);
      return (
        <div className="p-cards">
          {Array.from({ length: count }, (_, idx) => (
            <span key={idx}>
              <i />
              <b />
              <em />
            </span>
          ))}
        </div>
      );
    }

    case 'chips': {
      const chips = Array.isArray(arg) ? (arg as string[]) : [];
      return (
        <div className="p-chips">
          {chips.map((c, idx) => (
            <span key={idx}>{c}</span>
          ))}
        </div>
      );
    }

    case 'row':
      return (
        <div className={`p-row ${o.drift ? 'drift' : ''}${hlCls}`} {...hoverProps}>
          <span>{String(arg ?? '')}</span>
          <span className="r">{o.r ?? ''}</span>
          {marker}
        </div>
      );

    case 'seg': {
      const segs = Array.isArray(arg) ? (arg as string[]) : [];
      return (
        <div className="p-seg">
          {segs.map((s, idx) => (
            <span key={idx} className={idx === 0 ? 'on' : ''}>
              {s}
            </span>
          ))}
        </div>
      );
    }

    case 'order': {
      const tuple = Array.isArray(arg) ? (arg as string[]) : ['', '', ''];
      return (
        <div className="p-order">
          <i />
          <div>
            <b>订单 {tuple[0]}</b>
            <span>{tuple[2]}</span>
          </div>
          <em>{tuple[1]}</em>
        </div>
      );
    }

    case 'steps': {
      const steps = Array.isArray(arg) ? (arg as string[]) : [];
      const activeIdx = o.at ?? 0;
      return (
        <div className="p-steps">
          {steps.map((st, idx) => (
            <span key={idx} className={idx <= activeIdx ? 'on' : ''}>
              <i />
              {st}
            </span>
          ))}
        </div>
      );
    }

    case 'price':
      return (
        <div className="p-row total">
          <span>合计</span>
          <span className="r">{String(arg ?? '')}</span>
        </div>
      );

    case 'avatar':
      return (
        <div className="p-avatar">
          <i />
          <b>{String(arg ?? '')}</b>
        </div>
      );

    case 'addr': {
      const tuple = Array.isArray(arg) ? (arg as [string, string, number?]) : ['', ''];
      return (
        <div className="p-addr">
          <b>
            {tuple[0]}
            {tuple[2] ? <em>默认</em> : null}
          </b>
          <span>{tuple[1]}</span>
        </div>
      );
    }

    case 'upload':
      return (
        <div className={`p-upload${hlCls}`} {...hoverProps}>
          ＋ {String(arg ?? '')}
          {marker}
        </div>
      );

    case 'tabbar': {
      const activeIdx = Number(arg ?? 0);
      return (
        <div className="p-tabbar">
          {['首页', '分类', '购物车', '我的'].map((lbl, idx) => (
            <span key={lbl} className={idx === activeIdx ? 'on' : ''}>
              <i />
              {lbl}
            </span>
          ))}
        </div>
      );
    }

    // Web frame blocks
    case 'wtitle':
      return (
        <div className="w-title">
          <b>{String(arg ?? '')}</b>
          {o.right && (
            <RenderBlock
              node={o.right}
              marks={marks}
              kind={kind}
              hotTarget={hotTarget}
              onHoverTarget={onHoverTarget}
            />
          )}
        </div>
      );

    case 'wbtn':
      return (
        <span className={`w-btn${hlCls}`} {...hoverProps}>
          {String(arg ?? '')}
          {marker}
        </span>
      );

    case 'wfilters': {
      const items = Array.isArray(arg) ? (arg as string[]) : [];
      return (
        <div className={`w-filters${hlCls}`} {...hoverProps}>
          {items.map((x, idx) => (
            <span key={idx} className={idx === 0 ? 'on' : ''}>
              {x}
            </span>
          ))}
          {marker}
        </div>
      );
    }

    case 'wstats': {
      const stats = Array.isArray(arg) ? (arg as Array<[string, string]>) : [];
      return (
        <div className="w-stats">
          {stats.map(([k, v], idx) => (
            <span key={idx}>
              <em>{k}</em>
              <b>{v}</b>
            </span>
          ))}
        </div>
      );
    }

    case 'wtable': {
      const rows = Number(arg ?? 5);
      return (
        <div className="w-table">
          <div className="w-tr th">
            <i />
            <i />
            <i />
            <i />
          </div>
          {Array.from({ length: rows }, (_, idx) => (
            <div key={idx} className="w-tr">
              <i />
              <i />
              <i />
              <i />
            </div>
          ))}
        </div>
      );
    }

    case 'wchart':
      return (
        <div className="w-chart">
          {[40, 62, 48, 80, 66, 92, 74].map((h, idx) => (
            <i key={idx} style={{ height: `${h}%` }} />
          ))}
        </div>
      );

    case 'wsearch':
      return (
        <div className="w-search">
          <Icon name="search" size="xs" />
          {String(arg ?? '')}
        </div>
      );

    default:
      return null;
  }
};

export interface ProtoScreenProps {
  page: ProtoPage;
  snapshot: WorkspaceSnapshot;
  which?: 'cur' | 'prev';
  marks?: boolean;
  busy?: boolean;
  hotTarget?: string | null;
  onHoverTarget?: (t: string | null) => void;
}

export const ProtoScreen: React.FC<ProtoScreenProps> = ({
  page,
  snapshot,
  which = 'cur',
  marks = false,
  busy = false,
  hotTarget = null,
  onHoverTarget,
}) => {
  const tokens: DesignTokens = getTokensForProject(snapshot, page.project);
  const blocks = which === 'prev' ? (page.prev ?? []) : page.blocks;
  const kind: 'issue' | 'change' = page.state === 'issue' ? 'issue' : 'change';
  const proj = snapshot.projects.find((p) => p.id === page.project);
  const isWeb = proj?.frame === 'web';

  const cssVars = {
    '--pp': tokens.primary,
    '--pr': `${tokens.radius}px`,
    '--pf': tokens.field,
    '--pt': tokens.text,
    '--pm': tokens.muted,
    '--pbg': tokens.bg,
    '--pd': tokens.danger,
    fontFamily: `'${tokens.font}', var(--font-sans)`,
  } as React.CSSProperties;

  if (isWeb) {
    const sideNode = blocks.find((b) => b.type === 'wside');
    const activeSideIdx = typeof sideNode?.arg === 'number' ? sideNode.arg : -1;
    const mainBlocks = blocks.filter((b) => b.type !== 'wside');

    return (
      <div className={`webframe ${busy ? 'busy' : ''}`.trim()} style={cssVars}>
        <div className="w-bar">
          <i />
          <i />
          <i />
        </div>
        <div className="w-body">
          <div className="w-side">
            {['看板', '订单', '用户', '设置'].map((label, idx) => (
              <span key={label} className={activeSideIdx === idx ? 'on' : ''}>
                {label}
              </span>
            ))}
          </div>
          <div className="w-main">
            {mainBlocks.map((node, idx) => (
              <RenderBlock
                key={`${node.type}-${idx}`}
                node={node}
                marks={marks}
                kind={kind}
                hotTarget={hotTarget}
                onHoverTarget={onHoverTarget}
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`phone ${busy ? 'busy' : ''}`.trim()} style={cssVars}>
      {blocks.map((node, idx) => (
        <RenderBlock
          key={`${node.type}-${idx}`}
          node={node}
          marks={marks}
          kind={kind}
          hotTarget={hotTarget}
          onHoverTarget={onHoverTarget}
        />
      ))}
    </div>
  );
};

export interface ProtoThumbProps {
  page: ProtoPage;
  snapshot: WorkspaceSnapshot;
}

export const ProtoThumb: React.FC<ProtoThumbProps> = ({ page, snapshot }) => {
  const proj = snapshot.projects.find((p) => p.id === page.project);
  const isWeb = proj?.frame === 'web';
  const [w, h, s] = isWeb ? [440, 290, 0.5] : [300, 620, 0.42];
  // For webframe (880x580), scale by 0.25 to fit inside 220x145 or match Prototype's [440,290,0.5]
  const innerScale = isWeb ? 0.25 : s;
  const boxW = isWeb ? 220 : Math.round(w * s);
  const boxH = isWeb ? 145 : Math.round(h * s);

  return (
    <div className="thumb" style={{ width: boxW, height: boxH }}>
      <div className="thumb-in" style={{ transform: `scale(${innerScale})` }}>
        <ProtoScreen page={page} snapshot={snapshot} />
      </div>
    </div>
  );
};

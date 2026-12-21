import React from 'react';
import { registerModal, registerView, type RegisteredView } from '../registry';
import { ProtoSidebar } from './ProtoSidebar';
import { ProtoCanvasView } from './ProtoCanvasView';
import { ProtoFocusMain, ProtoFocusRight } from './ProtoFocusView';
import { DsDetailMain, DsDetailRight, DsLibraryView } from './DesignSystemViews';
import { NewDsModal, NewProtoPageModal } from './ProtoModals';
import './proto.css';

const protoView: RegisteredView = {
  id: 'proto',
  rail: 'proto',
  title: '原型',
  render({ route, snapshot }) {
    const sub = route.b;
    const id = route.c;

    // Single page focus view: #/proto/p/<id> or #/proto/page/<id>
    if ((sub === 'p' || sub === 'page') && id) {
      const page = snapshot.protoPages.find((p) => p.id === id);
      if (page) {
        return {
          rail: 'proto',
          main: <ProtoFocusMain page={page} snapshot={snapshot} />,
          right: <ProtoFocusRight page={page} snapshot={snapshot} />,
        };
      }
    }

    // Design Systems library & detail: #/proto/ds or #/proto/ds/<id>
    if (sub === 'ds') {
      const ds = id ? snapshot.designSystems.find((d) => d.id === id) : undefined;
      if (ds) {
        return {
          rail: 'proto',
          list: <ProtoSidebar active="ds" snapshot={snapshot} />,
          main: <DsDetailMain ds={ds} snapshot={snapshot} />,
          right: <DsDetailRight ds={ds} snapshot={snapshot} />,
        };
      }
      return {
        rail: 'proto',
        list: <ProtoSidebar active="ds" snapshot={snapshot} />,
        main: <DsLibraryView snapshot={snapshot} />,
      };
    }

    // Default tiled canvas: #/proto or #/proto/canvas
    return {
      rail: 'proto',
      list: <ProtoSidebar active="canvas" snapshot={snapshot} />,
      main: <ProtoCanvasView snapshot={snapshot} />,
    };
  },
};

registerView('proto', protoView);
registerModal('newDs', (modal, ctx) => <NewDsModal modal={modal} ctx={ctx} />);
registerModal('newProtoPage', (modal, ctx) => <NewProtoPageModal modal={modal} ctx={ctx} />);

export default protoView;

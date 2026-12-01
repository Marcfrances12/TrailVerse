import { Routes } from '@angular/router';
import { MainLayout } from './layouts/main-layout/main-layout';
import { PublicLayout } from './layouts/public-layout/public-layout';
import { authGuard } from './core/guards/auth.guard';
import { adminGuard } from './core/guards/admin.guard';

export const routes: Routes = [
  {
    path: 'login',
    loadChildren: () =>
      import('./features/auth/auth.routes').then((m) => m.AUTH_ROUTES)
  },
  {
    path: 'register',
    loadChildren: () =>
      import('./features/auth/auth.routes').then((m) => m.REGISTER_ROUTES)
  },
  {
    path: '',
    component: PublicLayout,
    children: [
      {
        path: '',
        loadChildren: () =>
          import('./features/home/home.routes').then((m) => m.HOME_ROUTES)
      },
      {
        path: 'shop',
        loadChildren: () =>
          import('./features/shop/shop.routes').then((m) => m.SHOP_ROUTES)
      },
      {
        path: 'perfil',
        canActivate: [authGuard],
        loadChildren: () =>
          import('./features/perfiles/perfiles.routes').then((m) => m.PERFILES_ROUTES)
      },
      {
        path: 'carrito',
        canActivate: [authGuard],
        loadChildren: () =>
          import('./features/cart/cart.routes').then((m) => m.CART_ROUTES)
      },
      {
        path: 'checkout',
        canActivate: [authGuard],
        loadChildren: () =>
          import('./features/checkout/checkout.routes').then((m) => m.CHECKOUT_ROUTES)
      }
    ]
  },
  {
    path: 'admin',
    component: MainLayout,
    canActivate: [authGuard, adminGuard],
    children: [
      {
        path: '',
        loadChildren: () =>
          import('./features/inicio/inicio.routes').then((m) => m.INICIO_ROUTES)
      },
      {
        path: 'rutas',
        loadChildren: () =>
          import('./features/rutas/rutas.routes').then((m) => m.RUTAS_ADMIN_ROUTES)
      },
      {
        path: 'localizaciones',
        loadChildren: () =>
          import('./features/localizaciones/localizaciones.routes').then((m) => m.LOCALIZACIONES_ROUTES)
      },
      {
        path: 'categorias',
        loadChildren: () =>
          import('./features/categorias/categorias.routes').then((m) => m.CATEGORIAS_ROUTES)
      },
      {
        path: 'hosts',
        loadChildren: () =>
          import('./features/hosts/hosts.routes').then((m) => m.HOSTS_ROUTES)
      },
      {
        path: 'usuarios',
        loadChildren: () =>
          import('./features/usuarios/usuarios.routes').then((m) => m.USUARIOS_ROUTES)
      },
      {
        path: 'perfiles',
        loadChildren: () =>
          import('./features/perfiles/perfiles.routes').then((m) => m.PERFILES_ADMIN_ROUTES)
      },
      {
        path: 'departures',
        loadChildren: () =>
          import('./features/departures/departures.routes').then((m) => m.DEPARTURES_ROUTES)
      },
      {
        path: 'comentarios',
        loadChildren: () =>
          import('./features/comentarios/comentarios.routes').then((m) => m.COMENTARIOS_ROUTES)
      },
      {
        path: 'pedidos',
        loadChildren: () =>
          import('./features/pedidos/pedidos.routes').then((m) => m.PEDIDOS_ROUTES)
      },
      {
        path: 'tickets',
        loadChildren: () =>
          import('./features/pedidos/pedidos.routes').then((m) => m.TICKETS_ROUTES)
      },
      {
        path: 'roles',
        loadChildren: () =>
          import('./features/roles/roles.routes').then((m) => m.ROLES_ROUTES)
      }
    ]
  },
  { path: '**', redirectTo: '' }
];

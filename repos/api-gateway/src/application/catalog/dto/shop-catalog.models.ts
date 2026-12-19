import { Field, Int, ObjectType } from '@nestjs/graphql';

@ObjectType('CatalogCategory')
export class CatalogCategoryModel {
  @Field()
  id: string;

  @Field()
  title: string;
}

@ObjectType('CatalogProduct')
export class CatalogProductModel {
  @Field({ description: 'Id do produto no catálogo; vai no createOrder' })
  productId: string;

  @Field()
  name: string;

  @Field(() => String, {
    nullable: true,
    description: 'Categoria do produto; nulo quando não tem',
  })
  categoryId: string | null;

  @Field(() => String, { nullable: true, description: 'Ex.: "350 ml"' })
  dosage: string | null;

  @Field(() => String, { nullable: true, description: 'Ex.: "Lata"' })
  containerType: string | null;

  @Field(() => Int, { description: 'Preço da oferta na loja' })
  priceInCents: number;
}

@ObjectType('ShopCatalog')
export class ShopCatalogModel {
  @Field(() => [CatalogCategoryModel], {
    description: 'Categorias usadas pelos produtos, em ordem de exibição',
  })
  categories: CatalogCategoryModel[];

  @Field(() => [CatalogProductModel], {
    description: 'Ofertas ativas da loja, em ordem de exibição',
  })
  products: CatalogProductModel[];
}

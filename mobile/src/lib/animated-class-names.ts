// On web, NativeWind turns className into styles only for components it knows. Reanimated's Animated components
// are not on its list, so on web they lose their classes (padding, borders, rounded corners). Register them here.
// A component made with Animated.createAnimatedComponent(...) that takes className needs the same line.
import { Platform } from 'react-native';
import Animated from 'react-native-reanimated';
import { cssInterop } from 'nativewind';

if (Platform.OS === 'web') {
  cssInterop(Animated.View, { className: 'style' });
  cssInterop(Animated.Text, { className: 'style' });
  cssInterop(Animated.Image, { className: 'style' });
  cssInterop(Animated.ScrollView, { className: 'style', contentContainerClassName: 'contentContainerStyle' });
  cssInterop(Animated.FlatList, {
    className: 'style',
    contentContainerClassName: 'contentContainerStyle',
    columnWrapperClassName: 'columnWrapperStyle',
    ListHeaderComponentClassName: 'ListHeaderComponentStyle',
    ListFooterComponentClassName: 'ListFooterComponentStyle',
  });
}

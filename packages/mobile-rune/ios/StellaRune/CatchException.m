#import "Bridging.h"

NSError *_Nullable StellaCatchException(NS_NOESCAPE void (^block)(void)) {
  @try {
    block();
    return nil;
  } @catch (NSException *exception) {
    NSString *reason = exception.reason ?: exception.name;
    return [NSError errorWithDomain:@"StellaObjCException"
                               code:1
                           userInfo:@{NSLocalizedDescriptionKey: reason, @"name": exception.name}];
  }
}
